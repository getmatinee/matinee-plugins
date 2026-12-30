// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Stand-in for the server's plugin host, with its scopes and limits but without a network, a directory or a library

package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/dop251/goja"
)

const (
	callTimeout     = 60 * time.Second
	storageKeyMax   = 256
	storageValueMax = 64 << 10
	storageQuota    = 8 << 20
)

var errOffline = errors.New("gojacheck has no network")

type host struct {
	vm        *goja.Runtime
	manifest  map[string]any
	store     map[string]string
	hooks     map[string]goja.Callable
	callback  goja.Callable
	events    map[string][]goja.Callable
	schedules []goja.Callable
	libraries []string
	onSync    goja.Callable
	offline   bool
	problems  []string
}

func runPlugin(path, src string, manifest map[string]any) []string {
	h := &host{
		vm:       goja.New(),
		manifest: manifest,
		store:    map[string]string{},
		hooks:    map[string]goja.Callable{},
		events:   map[string][]goja.Callable{},
	}
	h.vm.SetFieldNameMapper(goja.UncapFieldNameMapper())
	_ = h.vm.Set("matinee", h.api())
	if !h.call("loading", func() (goja.Value, error) { return h.vm.RunScript(path, src) }) {
		return h.problems
	}
	h.checkRows(h.manifest["config"])
	h.callEverything()
	return h.problems
}

func (h *host) problem(format string, args ...any) {
	h.problems = append(h.problems, fmt.Sprintf(format, args...))
}

// Reports a throw, unless the plugin only passed on that there is no network
func (h *host) call(what string, fn func() (goja.Value, error)) bool {
	h.offline = false
	timer := time.AfterFunc(callTimeout, func() { h.vm.Interrupt("timed out") })
	_, err := fn()
	timer.Stop()
	h.vm.ClearInterrupt()
	if err != nil && !(h.offline && strings.Contains(err.Error(), errOffline.Error())) {
		h.problem("%s failed: %v", what, err)
		return false
	}
	return true
}

func (h *host) hasScope(scope string) bool {
	scopes, _ := h.manifest["scopes"].([]any)
	return slices.Contains(scopes, any(scope))
}

func (h *host) checkRows(fields any) {
	rows, _ := fields.([]any)
	for _, field := range rows {
		row, _ := field.(map[string]any)
		for _, attribute := range []string{"action", "options_hook", "status_hook", "remove_hook"} {
			name, _ := row[attribute].(string)
			if name != "" && h.hooks[strings.ToLower(name)] == nil {
				h.problem("config field %v names the hook %q, which the plugin does not register", row["key"], name)
			}
		}
		h.checkRows(row["fields"])
	}
}

// Every entry point has to cope with an empty configuration, since an install starts the plugin before anything is entered
func (h *host) callEverything() {
	for _, name := range slices.Sorted(maps.Keys(h.hooks)) {
		h.callHook("hook "+name, h.hooks[name], map[string]string{})
	}
	if h.callback != nil {
		h.callHook("callback", h.callback, map[string]string{})
		h.callHook("callback with start=1", h.callback, map[string]string{"start": "1"})
	}
	media := map[string]any{"media_id": "1", "title": "Title", "media_type": "movie", "library_id": "1", "library_name": "Library"}
	job := map[string]any{"job_id": "1", "job_type": "scan", "library_id": "1", "library_name": "Library", "status": "completed"}
	for _, event := range slices.Sorted(maps.Keys(h.events)) {
		payload := map[string]map[string]any{"media.added": media, "scan.completed": job, "job.completed": job}[event]
		if payload == nil {
			h.problem("the server emits no event %q", event)
			continue
		}
		for _, handler := range h.events[event] {
			h.call("event "+event, func() (goja.Value, error) { return handler(goja.Undefined(), h.vm.ToValue(payload)) })
		}
	}
	for _, key := range h.libraries {
		h.call("sync of library "+key, func() (goja.Value, error) {
			if h.onSync == nil {
				return nil, errors.New("the plugin registered no sync")
			}
			return h.onSync(goja.Undefined(), h.vm.ToValue(map[string]any{"key": key, "step": 0}))
		})
	}
	for _, tick := range h.schedules {
		h.call("scheduled task", func() (goja.Value, error) { return tick(goja.Undefined()) })
	}
}

func (h *host) callHook(what string, fn goja.Callable, query map[string]string) {
	h.call(what, func() (goja.Value, error) {
		answer, err := fn(goja.Undefined(), h.vm.ToValue(map[string]any{
			"method": "GET", "path": "/", "query": query, "headers": map[string]string{}, "body": "",
			"baseUrl": "https://matinee.test/api", "webUrl": "https://matinee.test", "cookies": map[string]string{},
		}))
		if err != nil || answer == nil || goja.IsUndefined(answer) || goja.IsNull(answer) {
			return answer, err
		}
		var response struct {
			Status      int    `json:"status"`
			Body        string `json:"body"`
			ContentType string `json:"contentType"`
			Redirect    string `json:"redirect"`
			Cookies     []struct {
				Name   string `json:"name"`
				Value  string `json:"value"`
				MaxAge int    `json:"maxAge"`
			} `json:"cookies"`
		}
		raw, err := json.Marshal(answer.Export())
		if err == nil {
			err = json.Unmarshal(raw, &response)
		}
		if err != nil {
			return nil, fmt.Errorf("invalid answer: %w", err)
		}
		if strings.Contains(response.Body+response.Redirect, "undefined") {
			return nil, fmt.Errorf("the answer carries an undefined value: %s%s", response.Body, response.Redirect)
		}
		return answer, nil
	})
}

func (h *host) api() *goja.Object {
	nothing := func(goja.FunctionCall) goja.Value { return goja.Undefined() }
	line := func(call goja.FunctionCall) goja.Value {
		for _, arg := range call.Arguments {
			if strings.Contains(arg.String(), "undefined") {
				h.problem("a log line carries an undefined value: %s", arg)
			}
		}
		return goja.Undefined()
	}
	api := h.object(map[string]any{
		"manifest":  h.manifest,
		"version":   1,
		"log":       line,
		"debug":     line,
		"activity":  func(map[string]any) {},
		"getConfig": func() map[string]any { return map[string]any{} },
		"on":        func(event string, fn goja.Callable) { h.events[event] = append(h.events[event], fn) },
		"schedule":  func(everyMinutes int, fn goja.Callable) { h.schedules = append(h.schedules, fn) },
		"http": h.object(map[string]any{
			"fetch":      h.fetch,
			"onRequest":  func(name string, fn goja.Callable) { h.hooks[strings.ToLower(strings.TrimSpace(name))] = fn },
			"onCallback": func(fn goja.Callable) { h.callback = fn },
		}),
		"crypto": h.object(map[string]any{
			"randomToken":  randomToken,
			"sha256":       digest,
			"base64":       encodeBase64,
			"base64Decode": decodeBase64,
		}),
	})
	list := func() []map[string]any { return []map[string]any{} }
	scoped := map[string]map[string]any{
		"storage": {"storage": h.object(map[string]any{
			"get": h.storageGet,
			"set": func(key, value string) {
				if err := h.storageSet(key, value); err != nil {
					panic(h.vm.ToValue("storage.set: " + err.Error()))
				}
			},
			"delete": func(key string) { delete(h.store, key) },
		})},
		"playlists": {
			"playlists": h.object(map[string]any{
				"list": list,
				"get": func(id string) (map[string]any, error) {
					return nil, errors.New("playlist not found")
				},
				"create": func(owner, name string) (string, error) {
					return "", fmt.Errorf("user %q not found", owner)
				},
				"addTrack": nothing, "reconcileTracks": func() int { return 0 }, "removeTrack": nothing,
				"addGhostTrack": func() string { return "ghost" }, "removeGhostTrack": nothing, "clearGhostTracks": nothing,
			}),
			"music": h.object(map[string]any{"matchTrack": func() goja.Value { return goja.Null() }, "searchTracks": list}),
		},
		"watch-states": {
			"users": h.object(map[string]any{"list": list}),
			"media": h.object(map[string]any{"findByProviderIds": func() []string { return []string{} }}),
			"watch": h.object(map[string]any{"getStates": list, "setState": nothing}),
		},
		"libraries": {"libraries": h.object(map[string]any{
			"open": h.openLibrary,
			"put": func(string, map[string]any) map[string]any {
				return map[string]any{"added": 0, "replaced": 0, "local": 0}
			},
			"prune": func(_ string, keep []string) (int, error) {
				if len(keep) == 0 {
					return 0, errors.New("prune needs the ids to keep")
				}
				return 0, nil
			},
			"files": func(string) map[string]any { return map[string]any{} },
			"sync":  func(string, map[string]any) bool { return true }, "remove": nothing,
			"onSync": func(fn goja.Callable) { h.onSync = fn },
		})},
		"metadata-providers": {"registerMetadataProvider": func(def map[string]any) { h.definition("metadata provider", def, "id", "search", "details") }},
		"scanners":           {"registerScanner": func(def map[string]any) { h.definition("scanner", def, "id") }},
		"auth": {"auth": h.object(map[string]any{
			"registerProvider": func(def map[string]any) {
				if redirect, _ := def["redirect"].(bool); redirect {
					h.definition("sign-in provider", def, "name")
					return
				}
				h.definition("sign-in provider", def, "name", "authenticate")
			},
			"issueTicket": func(map[string]any) string { return "ticket" },
		})},
		"ldap": {"ldap": h.object(map[string]any{
			"connect":      func(map[string]any) (goja.Value, error) { h.offline = true; return nil, errOffline },
			"escapeFilter": func(text string) string { return text },
			"escapeDN":     func(text string) string { return text },
		})},
	}
	for scope, members := range scoped {
		if !h.hasScope(scope) {
			continue
		}
		for name, member := range members {
			_ = api.Set(name, member)
		}
	}
	return api
}

func (h *host) object(members map[string]any) *goja.Object {
	obj := h.vm.NewObject()
	for name, member := range members {
		_ = obj.Set(name, member)
	}
	return obj
}

func (h *host) definition(kind string, def map[string]any, required ...string) {
	for _, name := range required {
		if def[name] == nil || def[name] == "" {
			h.problem("the %s sets no %s", kind, name)
		}
	}
}

func (h *host) fetch(url string, _ map[string]any) (map[string]any, error) {
	if !h.hasScope("network") {
		return nil, errors.New("plugin does not declare the \"network\" scope")
	}
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		return nil, errors.New("only http(s) URLs are allowed")
	}
	h.offline = true
	return nil, errOffline
}

func (h *host) openLibrary(def map[string]any) (map[string]any, error) {
	key, _ := def["key"].(string)
	name, _ := def["name"].(string)
	base, _ := def["baseUrl"].(string)
	if key == "" || strings.TrimSpace(name) == "" || !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		return nil, errors.New("a library needs a key, a name and an http(s) baseUrl")
	}
	h.libraries = append(h.libraries, key)
	return map[string]any{"id": "library", "created": true, "folderFound": false}, nil
}

func (h *host) storageGet(key string) goja.Value {
	value, ok := h.store[key]
	if !ok {
		return goja.Null()
	}
	return h.vm.ToValue(value)
}

func (h *host) storageSet(key, value string) error {
	if len(key) > storageKeyMax {
		return fmt.Errorf("key exceeds %d bytes", storageKeyMax)
	}
	if len(value) > storageValueMax {
		return fmt.Errorf("value exceeds %d KiB", storageValueMax>>10)
	}
	used := len(key) + len(value)
	for other, stored := range h.store {
		if other != key {
			used += len(other) + len(stored)
		}
	}
	if used > storageQuota {
		return fmt.Errorf("plugin storage quota of %d MiB exhausted", storageQuota>>20)
	}
	h.store[key] = value
	return nil
}

func randomToken(n int) (string, error) {
	if n == 0 {
		n = 32
	}
	if n < 1 || n > 256 {
		return "", errors.New("crypto.randomToken: between 1 and 256 bytes")
	}
	buf := make([]byte, n)
	_, err := rand.Read(buf)
	return base64.RawURLEncoding.EncodeToString(buf), err
}

func digest(text, encoding string) (string, error) {
	sum := sha256.Sum256([]byte(text))
	switch encoding {
	case "", "hex":
		return hex.EncodeToString(sum[:]), nil
	case "base64url":
		return base64.RawURLEncoding.EncodeToString(sum[:]), nil
	}
	return "", fmt.Errorf("crypto.sha256: encoding %q is neither hex nor base64url", encoding)
}

func encodeBase64(text, variant string) (string, error) {
	switch variant {
	case "", "std":
		return base64.StdEncoding.EncodeToString([]byte(text)), nil
	case "url":
		return base64.RawURLEncoding.EncodeToString([]byte(text)), nil
	}
	return "", fmt.Errorf("crypto.base64: variant %q is neither std nor url", variant)
}

func decodeBase64(text string) (string, error) {
	clean := strings.NewReplacer("+", "-", "/", "_").Replace(strings.TrimRight(strings.TrimSpace(text), "="))
	out, err := base64.RawURLEncoding.DecodeString(clean)
	return string(out), err
}
