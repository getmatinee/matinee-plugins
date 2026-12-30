// Copyright (C) 2023-2026 Swissmakers GmbH
// Author: Michael André Reber
// License: AGPL-3.0-or-later
// https://github.com/getmatinee/matinee

// Package main loads every plugin in the server's Goja runtime against a stand-in host and calls what the plugin registered
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: gojacheck <plugin/main.js> [...]")
		os.Exit(2)
	}
	failed := false
	for _, path := range os.Args[1:] {
		problems := checkPlugin(path)
		for _, problem := range problems {
			fmt.Fprintf(os.Stderr, "error: %s: %s\n", path, problem)
		}
		if len(problems) > 0 {
			failed = true
			continue
		}
		fmt.Printf("ok: %s\n", path)
	}
	if failed {
		os.Exit(1)
	}
}

func checkPlugin(path string) []string {
	src, err := os.ReadFile(path)
	if err != nil {
		return []string{err.Error()}
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(path), "manifest.json"))
	if err != nil {
		return []string{err.Error()}
	}
	var manifest map[string]any
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return []string{"manifest.json: " + err.Error()}
	}
	return runPlugin(path, string(src), manifest)
}
