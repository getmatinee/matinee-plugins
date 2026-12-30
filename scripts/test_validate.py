# Copyright (C) 2024-2026 Swissmakers GmbH
# Author: Michael André Reber
# License: AGPL-3.0-or-later
# https://github.com/getmatinee/matinee

# Tests the registry rules of validate.py that have to agree with the server

import json
import os
import tempfile
import unittest

import validate


class RegistryRules(unittest.TestCase):
    def setUp(self):
        validate.errors.clear()

    def test_versions_order_the_way_the_server_orders_them(self):
        cases = [
            ("1.0.0", "1.0.0", 0),
            ("2.1.0", "2.2.0", -1),
            ("v2.2.1", "2.2.1", 0),
            ("2.2", "2.2.0", 0),
            ("2.10.0", "2.9.9", 1),
            ("2.2.1-rc1", "2.2.1", -1),
            ("2.2.1", "2.2.1-rc1", 1),
            ("2.2.1-rc1", "2.2.1-rc2", -1),
            ("2.2.1-rc1", "2.2.1-rc1", 0),
            ("1.0.0-beta", "0.9.0", 1),
            ("1", "1.0-rc1", 1),
        ]
        for a, b, want in cases:
            self.assertEqual(validate.compare_versions(a, b), want, (a, b))

    def check(self, pid, versions, newest):
        with tempfile.TemporaryDirectory() as root:
            plugin = {"id": pid, "name": "Test", "version": newest, "matinee_min": "2.1.0"}
            os.makedirs(os.path.join(root, "plugins", pid))
            with open(os.path.join(root, "plugins", pid, "manifest.json"), "w", encoding="utf-8") as fh:
                json.dump(plugin, fh)
            open(os.path.join(root, "plugins", pid, "main.js"), "w").close()
            entry = {"id": pid, "name": "Test", "versions": [
                {"version": v, "matinee_min": "2.1.0", "source": "plugins/%s/" % pid} for v in versions
            ]}
            with open(os.path.join(root, "registry.json"), "w", encoding="utf-8") as fh:
                json.dump({"plugins": [entry]}, fh)
            validate.check_registry(root)
        return list(validate.errors)

    def test_an_id_the_server_refuses_is_an_error(self):
        self.assertEqual(self.check("my-plugin", ["1.0.0"], "1.0.0"), [])
        for pid in ("My-Plugin", "-plugin", "my_plugin", "my.plugin", "a" * 65, "my-plugin\n"):
            validate.errors.clear()
            self.assertTrue(any("registry id" in e for e in self.check(pid, ["1.0.0"], "1.0.0")), pid)

    def test_the_release_is_newer_than_its_release_candidate(self):
        self.assertEqual(self.check("my-plugin", ["1.1.0-rc1", "1.1.0", "1.0.9"], "1.1.0"), [])

    def test_the_rows_of_a_list_follow_the_rules_of_every_other_row(self):
        text = {"key": "url", "label": "Address"}
        cases = [
            ([text, {"key": "_status", "label": "Status", "type": "info", "status_hook": "status"}], []),
            ([{"key": "user", "label": "User", "type": "select"}], ["must set options_hook"]),
            ([{"key": "id", "label": "Id"}], ["take no text field named 'id'"]),
            ([{"key": "tags", "label": "Tags", "type": "multiselect", "options_hook": "tags"}], ["take no multiselect field"]),
            ([{"key": "_more", "label": "More", "type": "section"}], ["take no section field"]),
            ([], ["must set fields"]),
        ]
        for fields, want in cases:
            validate.errors.clear()
            validate.check_config_fields("p", [{"key": "servers", "label": "Servers", "type": "list", "add_label": "Add", "fields": fields}])
            self.assertEqual(len(validate.errors), len(want), validate.errors)
            for part, error in zip(want, validate.errors):
                self.assertIn(part, error)

    def test_only_a_section_can_be_collapsed(self):
        validate.errors.clear()
        validate.check_config_fields("p", [{"key": "_more", "label": "More", "type": "section", "collapsed": True}])
        self.assertEqual(validate.errors, [])
        validate.check_config_fields("p", [{"key": "url", "label": "Address", "collapsed": True}])
        self.assertEqual(len(validate.errors), 1, validate.errors)


if __name__ == "__main__":
    unittest.main()
