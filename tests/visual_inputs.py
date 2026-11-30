
"""Shared, roomy real-model fixture for editor integration tests."""
from pretty_smd.pipeline import generate
from src.layout.engine import LayoutOptions

def roomy_scene():
    return generate({"id":"visual-fixture","schemaVersion":"0.1.0-draft","regions":[{
        "id":"root","vertices":[{"id":key,"kind":"state","displayName":key.upper()} for key in ("a","b","c")],
        "transitions":[{"id":"ab","sourceId":"a","targetId":"b","triggers":["go"]}]}]},
        options=LayoutOptions(layer_spacing=200,node_spacing=150,region_padding=100))
