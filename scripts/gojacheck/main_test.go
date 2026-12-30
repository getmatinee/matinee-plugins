// Copyright (C) 2024-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

package main

import (
	"strings"
	"testing"
)

func TestRunPlugin(t *testing.T) {
	row := func(attribute, hook string) []any {
		return []any{map[string]any{"key": "_row", "label": "Row", attribute: hook}}
	}
	cases := []struct {
		name   string
		src    string
		scopes []any
		config []any
		want   string
	}{
		{"a plugin reads its manifest under the JSON names", `if (matinee.manifest.id !== 'test' || matinee.manifest.matinee_min !== '2.1.0') throw new Error('unreadable')`, nil, nil, ""},
		{"a throw while loading fails", `matinee.nothing.call()`, nil, nil, "loading failed"},
		{"storage needs its scope", `matinee.storage.set('a', 'b')`, nil, nil, "loading failed"},
		{"a value of 64 KiB fits", `matinee.storage.set('a', 'x'.repeat(64 * 1024))`, []any{"storage"}, nil, ""},
		{"a larger value does not", `matinee.storage.set('a', 'x'.repeat(64 * 1024 + 1))`, []any{"storage"}, nil, "value exceeds 64 KiB"},
		{"the value limit counts bytes", `matinee.storage.set('a', '\u00e9'.repeat(40 * 1024))`, []any{"storage"}, nil, "value exceeds 64 KiB"},
		{"a key over 256 bytes is refused", `matinee.storage.set('k'.repeat(257), '')`, []any{"storage"}, nil, "key exceeds 256 bytes"},
		{"the quota covers all values together", `for (var i = 0; i < 130; i++) matinee.storage.set('k' + i, 'x'.repeat(65000))`, []any{"storage"}, nil, "quota of 8 MiB"},
		{"a missing value reads as null", `if (matinee.storage.get('a') !== null) throw new Error('not null')`, []any{"storage"}, nil, ""},
		{"fetch needs the network scope", `matinee.schedule(1, function () { matinee.http.fetch('https://example.com', {}) })`, nil, nil, "\"network\" scope"},
		{"a tick may pass on that the network is down", `matinee.schedule(1, function () { matinee.http.fetch('https://example.com', {}) })`, []any{"network"}, nil, ""},
		{"a tick that throws fails", `matinee.schedule(1, function () { null.x })`, nil, nil, "scheduled task failed"},
		{"a button needs its hook", ``, nil, row("action", "run"), "names the hook \"run\""},
		{"hook names ignore case", `matinee.http.onRequest('Run', function () { return {} })`, nil, row("action", "run"), ""},
		{"a hook answer with an undefined value fails", `matinee.http.onRequest('run', function () { return { redirect: '/' + matinee.manifest.iD } })`, nil, nil, "undefined value"},
		{"a hook answer of the wrong type fails", `matinee.http.onRequest('run', function () { return { body: {} } })`, nil, nil, "invalid answer"},
		{"an event the server never emits fails", `matinee.on('media.removed', function () {})`, nil, nil, "no event"},
		{"a row inside a list needs its hook too", ``, nil, []any{map[string]any{"key": "servers", "type": "list", "fields": row("status_hook", "status")}}, "names the hook \"status\""},
		{"libraries need their scope", `matinee.libraries.onSync(function () {})`, nil, nil, "loading failed"},
		{"an opened library needs a sync", `matinee.libraries.open({ key: 'a', name: 'A', baseUrl: 'http://a.test' })`, []any{"libraries"}, nil, "registered no sync"},
		{"the sync of an opened library runs", `matinee.libraries.open({ key: 'a', name: 'A', baseUrl: 'http://a.test' }); matinee.libraries.onSync(function (run) { matinee.libraries.prune(run.key, []) })`, []any{"libraries"}, nil, "prune needs"},
		{"a password provider needs authenticate", `matinee.auth.registerProvider({ name: 'Directory' })`, []any{"auth"}, nil, "sets no authenticate"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			manifest := map[string]any{"id": "test", "name": "Test", "version": "1.0.0", "matinee_min": "2.1.0", "scopes": c.scopes, "config": c.config}
			got := strings.Join(runPlugin("main.js", c.src, manifest), "\n")
			if c.want == "" && got != "" || !strings.Contains(got, c.want) {
				t.Errorf("problems = %q, want %q", got, c.want)
			}
		})
	}
}
