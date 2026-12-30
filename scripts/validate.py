#!/usr/bin/env python3
# Copyright (C) 2023-2026 Swissmakers GmbH
# Author: Michael André Reber
# License: AGPL-3.0-or-later
# https://github.com/getmatinee/matinee
"""Validate registry.json against the plugin manifests it describes.

registry.json duplicates each plugin's description, scopes and homepage so the
catalog can render before a plugin is installed. Nothing keeps those copies in
sync with the manifest, so this check does. It also holds every manifest to
the scopes the server enforces, the checksum a zip download needs, the
id form the server accepts, the rule that a plugin lives in the directory
named after its id, and the mechanical UI text rules for manifests and
plugin messages.

It is run from the repository root: python3 scripts/validate.py
"""

import functools
import json
import os
import re
import sys

# Typographic punctuation banned across the project, while accented letters stay allowed
BANNED = {
    "–": "en-dash (use -)",
    "—": "em-dash (use a comma or colon)",
    "‘": "curly quote (use ')",
    "’": "curly quote (use ')",
    "‚": "low quote (use ')",
    "“": "curly quote (use \")",
    "”": "curly quote (use \")",
    "„": "low quote (use \")",
    "•": "bullet (use - or *)",
    "…": "ellipsis (use ...)",
    "→": "arrow (use ->)",
    " ": "non-breaking space (use a normal space)",
}

SKIP_DIRS = {".git", "node_modules", "dist"}
SKIP_FILES = {os.path.join("scripts", "validate.py"), "LICENSE"}

CONFIG_TYPES = {"text", "password", "number", "boolean", "button", "select", "multiselect", "info", "usermatch", "list", "section"}

# The scopes the server checks through Manifest.HasScope. Anything else is a typo the admin would approve for nothing
SCOPES = {"storage", "network", "metadata-providers", "scanners", "watch-states", "playlists", "auth", "ldap", "libraries"}

UI_TEXT_BANNED = [
    (re.compile(r"\((?:s|es)\)"), "a (s) plural marker, write the plural the count needs"),
    (re.compile(r"\b(?:Failed to|Unable to)\b"), "a failure that does not read \"Could not ...\""),
    (re.compile(r"\bPlease\b"), "\"Please\", which the UI never says"),
]
MANIFEST_TEXT_BANNED = UI_TEXT_BANNED + [
    (re.compile(r";"), "a semicolon, write the second sentence"),
    (re.compile(r" [-/] "), "a \" - \" or \" / \" connector"),
    (re.compile(r" & "), "an \"&\", write \"and\""),
]
JS_STRING = re.compile(r"'(?:[^'\\\n]|\\.)*'|\"(?:[^\"\\\n]|\\.)*\"")

# The ids the server accepts. One entry with another id makes it refuse the whole registry
PLUGIN_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")

errors = []


def fail(msg):
    errors.append(msg)

def version_components(version):
    for part in str(version).removeprefix("v").split("."):
        digits, suffix = re.match(r"([0-9]*)(.*)", part.strip(), re.DOTALL).groups()
        yield int(digits or 0), suffix

# Orders like CompareVersions in the server, where a suffix such as -rc1 sorts below the bare release
def compare_versions(a, b):
    left, right = list(version_components(a)), list(version_components(b))
    width = max(len(left), len(right))
    left += [(0, "")] * (width - len(left))
    right += [(0, "")] * (width - len(right))
    for (na, sa), (nb, sb) in zip(left, right):
        ka, kb = (na, sa == "", sa), (nb, sb == "", sb)
        if ka != kb:
            return -1 if ka < kb else 1
    return 0

def check_typography(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, root)
            if rel in SKIP_FILES:
                continue
            try:
                with open(path, encoding="utf-8") as fh:
                    lines = fh.readlines()
            except (UnicodeDecodeError, OSError):
                continue
            for n, line in enumerate(lines, 1):
                for ch in line:
                    if ch in BANNED:
                        fail("%s:%d contains a %s" % (rel, n, BANNED[ch]))

def check_registry(root):
    with open(os.path.join(root, "registry.json"), encoding="utf-8") as fh:
        registry = json.load(fh)

    if not registry.get("plugins"):
        fail("registry.json lists no plugins")
        return

    for entry in registry["plugins"]:
        pid = entry.get("id", "")
        if not pid or not entry.get("name") or not entry.get("versions"):
            fail("registry entry %r must set id, name and versions" % pid)
            continue
        if not PLUGIN_ID.fullmatch(pid):
            fail("registry id %r must be 1 to 64 lower-case letters, digits or hyphens and start with a letter or digit" % pid)

        for version in entry["versions"]:
            has_source = bool(version.get("source"))
            has_download = bool(version.get("download"))
            if has_source == has_download:
                fail("%s %s: set exactly one of source or download" % (pid, version.get("version")))
            if has_download and not version.get("sha256"):
                fail("%s %s: download needs a sha256" % (pid, version.get("version")))

        latest = max(entry["versions"], key=functools.cmp_to_key(lambda a, b: compare_versions(a["version"], b["version"])))
        source = latest.get("source")
        if not source:
            continue

        plugin_dir = os.path.join(root, source)
        if not os.path.isdir(plugin_dir):
            fail("%s: source %r is not a directory" % (pid, source))
            continue
        if os.path.basename(os.path.normpath(source)) != pid:
            fail("%s: source %r must be the directory named after the id" % (pid, source))

        manifest_path = os.path.join(plugin_dir, "manifest.json")
        if not os.path.isfile(manifest_path):
            fail("%s: %s/manifest.json is missing" % (pid, source))
            continue
        with open(manifest_path, encoding="utf-8") as fh:
            manifest = json.load(fh)

        if manifest.get("id") != pid:
            fail("%s: manifest id is %r" % (pid, manifest.get("id")))
        if manifest.get("version") != latest["version"]:
            fail("%s: manifest version %r does not match the newest registry version %r"
                 % (pid, manifest.get("version"), latest["version"]))

        main = manifest.get("main") or "main.js"
        if not os.path.isfile(os.path.join(plugin_dir, main)):
            fail("%s: entrypoint %r is missing from %s" % (pid, main, source))

        icon = manifest.get("icon")
        if icon and not os.path.isfile(os.path.join(plugin_dir, icon)):
            fail("%s: icon %r is missing from %s" % (pid, icon, source))

        for field in ("name", "author", "description", "scopes", "homepage"):
            if entry.get(field) != manifest.get(field):
                fail("%s: %s differs between registry.json and manifest.json" % (pid, field))
        if manifest.get("matinee_min") != latest.get("matinee_min"):
            fail("%s: matinee_min %r does not match the newest registry version's %r"
                 % (pid, manifest.get("matinee_min"), latest.get("matinee_min")))

        check_scopes(pid, manifest.get("scopes") or [])
        check_config_fields(pid, manifest.get("config") or [])

def check_text(where, text, rules):
    for pattern, what in rules:
        if pattern.search(text):
            fail("%s contains %s: %r" % (where, what, text))

def check_ui_text(root):
    plugins_dir = os.path.join(root, "plugins")
    for pid in sorted(os.listdir(plugins_dir)):
        manifest_path = os.path.join(plugins_dir, pid, "manifest.json")
        if not os.path.isfile(manifest_path):
            continue
        with open(manifest_path, encoding="utf-8") as fh:
            manifest = json.load(fh)
        for key in ("name", "description"):
            check_text("%s manifest %s" % (pid, key), manifest.get(key) or "", MANIFEST_TEXT_BANNED)
        for field in with_nested(manifest.get("config", [])):
            for key in ("label", "description", "add_label", "remove_confirm"):
                check_text("%s config %s %s" % (pid, field.get("key"), key), field.get(key) or "", MANIFEST_TEXT_BANNED)
        main_path = os.path.join(plugins_dir, pid, manifest.get("main", "main.js"))
        if not os.path.isfile(main_path):
            continue
        with open(main_path, encoding="utf-8") as fh:
            for n, line in enumerate(fh, 1):
                if line.lstrip().startswith("//"):
                    continue
                for literal in JS_STRING.findall(line):
                    check_text("plugins/%s/%s:%d" % (pid, os.path.basename(main_path), n), literal[1:-1], UI_TEXT_BANNED)

def check_scopes(pid, scopes):
    for scope in scopes:
        if scope not in SCOPES:
            fail("%s: unknown scope %r (one of %s)" % (pid, scope, ", ".join(sorted(SCOPES))))

# The fields of the config with those of its lists
def with_nested(fields):
    for field in fields:
        yield field
        yield from field.get("fields") or []

def check_config_fields(pid, fields, nested=False):
    for field in fields:
        key = field.get("key")
        if not key or not field.get("label"):
            fail("%s: every config field must set key and label (got %r)" % (pid, field))
            continue
        ftype = field.get("type", "text")
        if ftype not in CONFIG_TYPES:
            fail("%s: config field %r has unknown type %r (one of %s)"
                 % (pid, key, ftype, ", ".join(sorted(CONFIG_TYPES))))
        if ftype == "button" and not field.get("action"):
            fail("%s: button field %r must set action" % (pid, key))
        if ftype in ("select", "multiselect", "usermatch") and not field.get("options_hook"):
            fail("%s: %s field %r must set options_hook" % (pid, ftype, key))
        if ftype == "info" and not field.get("status_hook"):
            fail("%s: info field %r must set status_hook" % (pid, key))
        if field.get("collapsed") and ftype != "section":
            fail("%s: %s field %r cannot be collapsed, only a section can" % (pid, ftype, key))
        if ftype == "list":
            if nested or not field.get("fields") or not field.get("add_label"):
                fail("%s: list field %r must set fields and add_label, and a list holds no other list" % (pid, key))
            check_config_fields(pid, field.get("fields") or [], True)
        if nested and (ftype in ("multiselect", "usermatch", "section") or key == "id"):
            fail("%s: list entries take no %s field named %r" % (pid, ftype, key))

def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    check_registry(root)
    check_typography(root)
    check_ui_text(root)
    if errors:
        for e in errors:
            print("error: %s" % e, file=sys.stderr)
        print("\n%d problem(s) found." % len(errors), file=sys.stderr)
        return 1
    print("registry.json and every plugin manifest agree. typography is clean!")
    return 0

if __name__ == "__main__":
    sys.exit(main())
