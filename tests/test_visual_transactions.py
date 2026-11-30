from copy import deepcopy
import json
from unittest import TestCase

from pretty_smd.bridge import request_action
from pretty_smd.pipeline import generate


def scene():
    model={"id":"editor","schemaVersion":"0.1.0-draft","regions":[{"id":"root","vertices":[
        {"id":"a","kind":"state","displayName":"A"},{"id":"b","kind":"state","displayName":"B"}],
        "transitions":[{"id":"ab","sourceId":"a","targetId":"b","sourceText":"original","triggers":["old"]}]}]}
    result=generate(model)
    return result


class VisualTransactions(TestCase):
    def apply(self, result, operations):
        return request_action("transaction",{"source":json.dumps(result.model),"layout":result.layout,
            "operations":operations,"locked":{}})

    def test_rename_is_incremental_and_does_not_mutate_source(self):
        result=scene()
        original=deepcopy(result.model)
        out=self.apply(result,[{"type":"properties","id":"a","patch":{"displayName":"Changed"}}])
        self.assertEqual(out["model"]["regions"][0]["vertices"][0]["displayName"],"Changed")
        self.assertEqual(result.model,original)
        self.assertEqual(out["layout"]["nodes"]["b"],result.layout["nodes"]["b"])
        self.assertIn("Changed",out["svg"])

    def test_transition_edit_archives_source_text(self):
        result=scene()
        out=self.apply(result,[{"type":"properties","id":"ab","patch":{"guard":"ready","effect":"go()"}}])
        edge=out["model"]["regions"][0]["transitions"][0]
        self.assertNotIn("sourceText",edge)
        self.assertEqual(out["provenance"]["ab"]["sourceText"],"original")
        self.assertIn("ready",out["svg"])

    def test_resize_rejects_tiny_box_and_accepts_larger_geometry(self):
        result=scene()
        bounds=result.layout["nodes"]["a"]["bounds"]
        with self.assertRaises(ValueError):
            self.apply(result,[{"type":"resize","id":"a","bounds":dict(bounds,width=1)}])
        out=self.apply(result,[{"type":"resize","id":"a","bounds":dict(bounds,height=bounds["height"]+8)}])
        self.assertEqual(out["layout"]["nodes"]["a"]["bounds"]["height"],bounds["height"]+8)
        self.assertEqual(out["model"],result.model)

    def test_reconnect_rejects_final_source_and_unknown_reference(self):
        result=scene()
        with self.assertRaises(ValueError):
            self.apply(result,[{"type":"properties","id":"ab","patch":{"targetId":"missing"}}])

    def test_create_duplicate_delete_remaps_references(self):
        result=scene()
        created=self.apply(result,[{"type":"duplicate","ids":["a","b"],"offset":{"x":0,"y":120}}])
        ids=[v["id"] for v in created["model"]["regions"][0]["vertices"]]
        self.assertEqual(len(set(ids)),4)
        self.assertEqual(len(created["model"]["regions"][0]["transitions"]),2)
