"""Integration tests for G01 Process Algebra frontend and smd-renderer1 Schema 1.0 adapter inside Group F."""

import json
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
import unittest

from pretty_smd import InputError, generate
from pretty_smd.web import AppServer
from src.model import PA_EXAMPLES, ModelError, PAConverterAdapter, Schema1ConverterAdapter, transform_model


class PAIntegrationTests(unittest.TestCase):
    def test_hierarchical_pa_envelope_compiles_layouts_and_renders(self):
        result = generate(PA_EXAMPLES["pa-hierarchical"], input_format="pa", algorithm="topology")
        self.assertIn("Operating", result.svg)
        self.assertIn("Motor Control", result.svg)
        self.assertIn("Monitoring", result.svg)
        self.assertIn("initialize()", result.svg)
        self.assertIn("ok [valid]", result.svg)
        self.assertEqual(result.quality["disconnected_anchors"], 0)
        self.assertTrue(any(w.code == "pa-preview-profile" for w in result.warnings))

    def test_raw_pa_string_compiles_with_opt_in_preview_and_advanced_layout(self):
        raw = '(["Operating"]: (["Motor Control"]: pseudo(initial: i1 . (["Active"]: entry(i2: i3 . C)))) par (["Monitoring"]: pseudo(initial: i4 . ((i5 . C) alt (i6 . C)))))'
        result = generate(raw, input_format="auto", algorithm="advanced", mode="fast")
        self.assertIn("Operating", result.svg)
        self.assertIn("Active", result.svg)
        self.assertTrue(result.quality["semantic_preservation"])

    def test_pa_supports_guarded_alt_sequence_defer_invariant_and_rejects_unresolved(self):
        model = transform_model({
            "source": '(i1 . C) >> (["Wait", defer[timeout], invariant[count > 0]]: i2 . C)',
            "metadata": {
                "preview": {
                    "hierarchy": "composite",
                    "namedGroup": "entry-state",
                    "sequence": "continuation",
                    "attributeBinding": "entry-state",
                    "rootContinuation": {"kind": "simple", "name": "Done"},
                },
                "interactions": {"i1": {"trigger": "go"}, "i2": {"trigger": "stop"}},
            },
        }, PAConverterAdapter())
        wait_v = next(v for v in model["regions"][0]["vertices"] if v.get("displayName") == "Wait")
        self.assertEqual(wait_v["behaviors"]["defer"], ["timeout"])
        self.assertEqual(wait_v["behaviors"]["invariant"], "count > 0")

        with self.assertRaisesRegex(InputError, "external Converter"):
            generate("i1 . ◉", input_format="pa")
        with self.assertRaises(ModelError):
            PAConverterAdapter().adapt("C alt C par C")


class Schema1IntegrationTests(unittest.TestCase):
    def test_schema1_converts_and_preserves_junction_behaviors_and_unnamed_nodes(self):
        schema1 = {
            "schemaVersion": "1.0",
            "width": 900,
            "height": 520,
            "states": [
                {"id": "unnamed-node", "kind": "simple", "x": 100, "y": 180, "width": 140, "height": 60},
                {
                    "id": "proc", "kind": "composite", "name": "Processing", "x": 360, "y": 100, "width": 320, "height": 260,
                    "behaviors": [{"kind": "entry", "expression": "init()"}, {"kind": "defer", "event": "pause"}],
                    "regions": [{
                        "id": "reg-unnamed",
                        "states": [{"id": "work", "kind": "simple", "name": "Working", "x": 420, "y": 210, "width": 120, "height": 50}],
                        "pseudostates": [{"id": "hist", "type": "deepHistory", "x": 390, "y": 235}],
                        "transitions": [{"path": [{"x": 390, "y": 235}, {"x": 420, "y": 235}], "effect": "resume()"}],
                    }],
                },
            ],
            "pseudostates": [
                {"id": "junc", "type": "junction", "x": 290, "y": 210},
                {"id": "end", "type": "final", "x": 760, "y": 210},
            ],
            "transitions": [
                {"id": "proc", "path": [{"x": 240, "y": 210}, {"x": 290, "y": 210}], "label": "go [ok] / act()"},
                {"path": [{"x": 290, "y": 210}, {"x": 360, "y": 210}], "guard": "ready"},
                {"path": [{"x": 680, "y": 210}, {"x": 760, "y": 210}], "trigger": "done"},
            ],
        }
        result = generate(schema1, input_format="auto", algorithm="topology")
        self.assertIn("Processing", result.svg)
        self.assertIn("Working", result.svg)
        self.assertIn("H*", result.svg)
        self.assertIn("entry / init()", result.svg)
        self.assertIn("defer pause", result.svg)
        self.assertIn("/ resume()", result.svg)
        self.assertNotIn(">unnamed-node<", result.svg)
        self.assertNotIn(">reg-unnamed<", result.svg)
        self.assertIn('data-node-id="junc" data-kind="junction"', result.svg)
        self.assertTrue(any(w.code == "schema1-adapted" for w in result.warnings))

    def test_schema1_rejects_invalid_input(self):
        with self.assertRaises(ModelError):
            Schema1ConverterAdapter().adapt({"schemaVersion": "2.0"})


class WebIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = AppServer(0)
        cls.thread = Thread(target=cls.app.serve_forever)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.app.shutdown()
        cls.thread.join()
        cls.app.server_close()

    def test_web_api_serves_pa_and_schema1_examples_and_generates_diagrams(self):
        conn = HTTPConnection("127.0.0.1", self.app.server_port, timeout=8)
        try:
            conn.request("GET", "/api/examples")
            res = conn.getresponse()
            self.assertEqual(res.status, 200)
            examples = json.loads(res.read())
            self.assertIn("pa-hierarchical", examples)
            self.assertIn("schema1-sample", examples)

            for fmt, src in (
                ("pa", json.dumps(examples["pa-hierarchical"])),
                ("pa", examples["pa-alternative"]["source"]),
                ("schema1", json.dumps(examples["schema1-sample"])),
            ):
                conn.request(
                    "POST",
                    "/api/generate",
                    json.dumps({"source": src, "format": fmt, "algorithm": "topology"}).encode("utf-8"),
                    {"Content-Type": "application/json"},
                )
                post_res = conn.getresponse()
                body = json.loads(post_res.read())
                self.assertEqual(post_res.status, 200, body)
                self.assertIn("<svg", body["svg"])
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
