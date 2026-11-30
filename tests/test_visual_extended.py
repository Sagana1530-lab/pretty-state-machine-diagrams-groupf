
"""Behavioral invariants of the visual transaction API (real Python modules)."""
from copy import deepcopy
import json
from types import SimpleNamespace
from unittest import TestCase

from pretty_smd.bridge import execute_json, request_action
from src.layout.editor import validate_scene
from tests.visual_inputs import roomy_scene

class ExtendedVisualTests(TestCase):
    def apply(self, scene, operations, **metadata):
        return request_action("transaction",{"source":json.dumps(scene.model),"layout":scene.layout,
            "operations":operations,**metadata})

    def test_route_label_reconnect_and_invalid_uml_are_atomic(self):
        scene=roomy_scene()
        p=deepcopy(scene.layout["edges"]["ab"]["points"])
        p[1]["x"]=p[2]["x"]=300
        result=self.apply(scene,[{"type":"route","id":"ab","points":p}])
        self.assertEqual(result["model"],scene.model)
        self.assertEqual(result["layout"]["edges"]["ab"]["points"],p)
        label=result["layout"]["edges"]["ab"]["labelBounds"]
        result=self.apply(SimpleNamespace(**result),[{"type":"label","id":"ab","bounds":dict(label,y=label["y"]+60)}])
        result=self.apply(SimpleNamespace(**result),[{"type":"properties","id":"ab","patch":{"targetId":"c"}}])
        self.assertEqual(result["model"]["regions"][0]["transitions"][0]["targetId"],"c")
        validate_scene(result["model"],result["layout"])
        final=deepcopy(scene.model)
        final["regions"][0]["vertices"][0]={"id":"a","kind":"final"}
        with self.assertRaises(ValueError):
            self.apply(scene,[{"type":"replaceModel","model":final}])
        self.assertEqual(scene.model["regions"][0]["vertices"][0]["kind"],"state")

    def test_paste_after_source_deleted_uses_snapshot_and_new_ids(self):
        scene=roomy_scene()
        removed=self.apply(scene,[{"type":"delete","ids":["a","b"]}])
        result=self.apply(SimpleNamespace(**removed),[{"type":"paste","ids":["a","b"],
            "model":scene.model,"layout":scene.layout,"regionId":"root","offset":{"x":0,"y":0}}])
        self.assertEqual(len(result["model"]["regions"][0]["vertices"]),3)
        edge=result["model"]["regions"][0]["transitions"][0]
        self.assertNotIn(edge["sourceId"],["a","b"])
        self.assertNotIn(edge["targetId"],["a","b"])
        validate_scene(result["model"],result["layout"])

    def test_json_replacement_places_nested_composite_and_keeps_existing_positions(self):
        scene=roomy_scene()
        model=deepcopy(scene.model)
        model["regions"][0]["vertices"].append({"id":"outer","kind":"composite","regions":[{
            "id":"inner","vertices":[{"id":"child","kind":"state"}],"transitions":[]}]})
        result=self.apply(scene,[{"type":"replaceModel","model":model}])
        self.assertIn("child",result["layout"]["nodes"])
        self.assertIn("inner",result["layout"]["regions"])
        for key,value in scene.layout["nodes"].items():
            self.assertEqual(result["layout"]["nodes"][key],value)
        validate_scene(result["model"],result["layout"])

    def test_invalid_operations_return_diagnostics_not_uncaught_exceptions(self):
        scene=roomy_scene()
        for operation in ({"type":"move"},{"type":"properties","id":[],"patch":{}},
                          {"type":"resize","id":"a"},{"type":"properties","id":"ab","patch":{"sourceId":None}},
                          {"type":"properties","id":"a","patch":{"behaviors":[]}},
                          {"type":"create","regionId":"root","element":{"kind":"banana"}}):
            with self.subTest(operation=operation):
                response=json.loads(execute_json("transaction",json.dumps({"source":json.dumps(scene.model),
                    "layout":scene.layout,"operations":[operation]})))
                self.assertEqual(response["status"],422)
                self.assertEqual(response["body"]["diagnostics"][0]["severity"],"error")

    def test_locked_resize_and_delete_rejected_and_delete_preview_includes_edges(self):
        scene=roomy_scene()
        b=scene.layout["nodes"]["a"]["bounds"]
        locks={"a":{axis:b[axis] for axis in ("x","y")}}
        for operation in ({"type":"resize","id":"a","bounds":dict(b,height=80)},{"type":"delete","ids":["a"]}):
            with self.assertRaises(ValueError):
                self.apply(scene,[operation],locked=locks)
        preview=request_action("delete-preview",{"source":json.dumps(scene.model),"ids":["a"]})
        self.assertEqual(set(preview["removed"]),{"a","ab"})
        result=self.apply(scene,[{"type":"delete","ids":["a"]}])
        self.assertFalse(result["model"]["regions"][0]["transitions"])

    def test_duplicate_model_json_keys_rejected_and_valid_layout_roundtrips(self):
        scene=roomy_scene()
        text=json.dumps(scene.model).replace('"id": "a"','"id": "lost", "id": "a"')
        with self.assertRaises(ValueError):
            self.apply(scene,[{"type":"replaceModel","text":text}])
        result=self.apply(scene,[{"type":"replaceLayout","text":json.dumps(scene.layout)}])
        self.assertEqual(result["layout"],scene.layout)

    def test_composite_resize_and_add_region_preserve_child_positions(self):
        scene=roomy_scene()
        result=self.apply(scene,[{"type":"create","regionId":"root","element":{"kind":"composite"},"x":700,"y":100}])
        parent=result["created"][0]
        composite=next(v for v in result["model"]["regions"][0]["vertices"] if v["id"]==parent)
        region=composite["regions"][0]["id"]
        original=result["layout"]["regions"][region]["bounds"]
        b=result["layout"]["nodes"][parent]["bounds"]
        resized=self.apply(SimpleNamespace(**result),[{"type":"resize","id":parent,"bounds":dict(b,width=b["width"]+100,height=b["height"]+100)}])
        self.assertGreater(resized["layout"]["regions"][region]["bounds"]["width"],original["width"])
        orthogonal=self.apply(SimpleNamespace(**resized),[{"type":"addRegion","id":parent}])
        composite=next(v for v in orthogonal["model"]["regions"][0]["vertices"] if v["id"]==parent)
        self.assertEqual(len(composite["regions"]),2)
        self.assertNotIn("displayName",composite["regions"][1])
        self.assertEqual(orthogonal["layout"]["nodes"]["a"],scene.layout["nodes"]["a"])
        validate_scene(orthogonal["model"],orthogonal["layout"])

    def test_auto_label_keeps_manual_route_and_allocator_reserves_model_id(self):
        scene=roomy_scene()
        points=deepcopy(scene.layout["edges"]["ab"]["points"])
        points[1]["x"]=points[2]["x"]=300
        routed=self.apply(scene,[{"type":"route","id":"ab","points":points}])
        result=self.apply(SimpleNamespace(**routed),[{"type":"autoLabel","id":"ab"}])
        self.assertEqual(result["layout"]["edges"]["ab"]["points"],points)
        from pretty_smd.pipeline import generate
        model=deepcopy(scene.model)
        model["id"]="state-1"
        source=generate(model)
        created=self.apply(source,[{"type":"create","regionId":"root","element":{"kind":"state"},"x":700,"y":100}])
        self.assertNotEqual(created["created"][0],model["id"])
