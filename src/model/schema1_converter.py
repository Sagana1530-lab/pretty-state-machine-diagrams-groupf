"""Adapter converting external Schema 1.0 JSON (smd-renderer1) into Group F 0.1.0-draft SMD JSON."""

from __future__ import annotations

import math
import re
from typing import Any

from .model import Diagnostic, InternalIdGenerator, Model, ModelError, build_model

_PSEUDO_MAP = {
    "initial": "initial",
    "final": "final",
    "terminate": "terminate",
    "choice": "choice",
    "junction": "junction",
    "shallowHistory": "shallowHistory",
    "deepHistory": "deepHistory",
    "fork": "fork",
    "join": "join",
    "entryPoint": "entryPoint",
    "exitPoint": "exitPoint",
}


def is_schema1_model(document: object) -> bool:
    return isinstance(document, dict) and document.get("schemaVersion") == "1.0"


def _num(v: object) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _point_to_box_distance(px: float, py: float, box: tuple[float, float, float, float]) -> float:
    x, y, w, h = box
    dx = x - px if px < x else (px - (x + w) if px > x + w else 0.0)
    dy = y - py if py < y else (py - (y + h) if py > y + h else 0.0)
    return math.hypot(dx, dy)


def _convert_behaviors(state: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if isinstance(state.get("invariant"), str) and state["invariant"].strip():
        out["invariant"] = state["invariant"].strip()
    if isinstance(state.get("behaviors"), list):
        for item in state["behaviors"]:
            if not isinstance(item, dict):
                continue
            kind = item.get("kind") or "do"
            if kind == "defer":
                ev = item.get("event")
                if isinstance(ev, str) and ev.strip():
                    out["defer"] = [*out.get("defer", []), ev.strip()]
            elif kind == "invariant":
                expr = item.get("expression")
                if isinstance(expr, str) and expr.strip():
                    out["invariant"] = expr.strip()
            elif kind in ("entry", "exit", "do"):
                parts = [p.strip() for p in (item.get("event"), item.get("expression")) if isinstance(p, str) and p.strip()]
                if parts:
                    out[kind] = [*out.get(kind, []), ": ".join(parts)]
    return out


def _convert_transition_fields(tr: dict[str, Any]) -> dict[str, Any]:
    fields: dict[str, Any] = {}
    if isinstance(tr.get("trigger"), str) and tr["trigger"].strip():
        fields["triggers"] = [tr["trigger"].strip()]
    if isinstance(tr.get("guard"), str) and tr["guard"].strip():
        fields["guard"] = re.sub(r"^\[(.*)\]$", r"\1", tr["guard"].strip())
    if isinstance(tr.get("effect"), str) and tr["effect"].strip():
        fields["effect"] = re.sub(r"^/\s*", "", tr["effect"].strip())
    if isinstance(tr.get("label"), str) and tr["label"].strip():
        fields["sourceText"] = tr["label"].strip()
    return fields


class Schema1ConverterAdapter:
    """Adapt Schema 1.0 JSON (smd-renderer1) into a validated Group F 0.1.0-draft model."""

    def adapt(self, source: object) -> Model:
        if not is_schema1_model(source):
            raise ModelError(Diagnostic.at("invalid-input", (), "Schema 1.0: expected object with schemaVersion '1.0'."))
        assert isinstance(source, dict)
        if not isinstance(source.get("states"), list) or not isinstance(source.get("transitions"), list):
            raise ModelError(Diagnostic.at("invalid-input", (), "Schema 1.0: top-level states and transitions arrays required."))

        ids = InternalIdGenerator(["schema1-model", "root"])
        raw_id_to_vertex: dict[str, str] = {}
        boxes: dict[str, tuple[float, float, float, float]] = {}
        pending_edges: list[tuple[dict[str, Any], dict[str, Any], list[str]]] = []

        def clean_id(raw: object, role: str) -> str:
            if isinstance(raw, str) and raw.strip() and not re.search(r"\s", raw):
                candidate = raw.strip()
                if candidate not in ids._reserved:
                    ids._reserved.add(candidate)
                    return candidate
            return ids.allocate(role)

        def convert_pseudo(p: dict[str, Any], scope: list[str]) -> dict[str, Any]:
            raw_type = p.get("pseudoType") or p.get("type")
            mapped = _PSEUDO_MAP.get(raw_type)
            if not mapped:
                raise ModelError(Diagnostic.at("invalid-node-kind", (), f"Schema 1.0: unsupported pseudostate type {raw_type!r}."))
            if not (_num(p.get("x")) and _num(p.get("y"))):
                raise ModelError(Diagnostic.at("invalid-input", (), f"Schema 1.0: pseudostate {p.get('id') or raw_type} needs numeric x and y."))
            vid = clean_id(p.get("id"), "vertex")
            r = float(p["radius"]) if _num(p.get("radius")) and float(p["radius"]) > 0 else 9.0
            boxes[vid] = (float(p["x"]) - r, float(p["y"]) - r, 2 * r, 2 * r)
            scope.append(vid)
            if isinstance(p.get("id"), str) and p["id"] and p["id"] not in raw_id_to_vertex:
                raw_id_to_vertex[p["id"]] = vid
            v: dict[str, Any] = {"id": vid, "kind": "final"} if mapped == "final" else {"id": vid, "kind": "pseudostate", "pseudostateKind": mapped}
            if isinstance(p.get("name"), str) and p["name"].strip():
                v["displayName"] = p["name"].strip()
            return v

        def convert_state(s: dict[str, Any], scope: list[str]) -> dict[str, Any]:
            if not isinstance(s, dict):
                raise ModelError(Diagnostic.at("invalid-input", (), "Schema 1.0: state must be object."))
            if s.get("kind") == "pseudostate":
                return convert_pseudo(s, scope)
            if s.get("kind") not in ("simple", "composite", "submachine"):
                raise ModelError(Diagnostic.at("invalid-node-kind", (), f"Schema 1.0: unsupported state kind {s.get('kind')!r}."))
            if not all(_num(s.get(k)) for k in ("x", "y", "width", "height")) or s["width"] <= 0 or s["height"] <= 0:
                raise ModelError(Diagnostic.at("invalid-input", (), f"Schema 1.0: state {s.get('id') or '(unnamed)'} needs positive numeric geometry."))

            vid = clean_id(s.get("id"), "vertex")
            boxes[vid] = (float(s["x"]), float(s["y"]), float(s["width"]), float(s["height"]))
            scope.append(vid)
            if isinstance(s.get("id"), str) and s["id"] and s["id"] not in raw_id_to_vertex:
                raw_id_to_vertex[s["id"]] = vid

            has_regions = isinstance(s.get("regions"), list) and len(s["regions"]) > 0
            v: dict[str, Any] = {"id": vid, "kind": "composite" if has_regions else "state"}
            if isinstance(s.get("name"), str) and s["name"].strip():
                v["displayName"] = s["name"].strip()
            elif s.get("kind") == "submachine" and isinstance(s.get("submachine"), str) and s["submachine"].strip():
                v["displayName"] = f"«submachine» {s['submachine'].strip()}"
            if s.get("kind") == "submachine" and isinstance(s.get("submachine"), str) and s["submachine"].strip() and "displayName" in v and s["submachine"].strip() not in v["displayName"]:
                v["displayName"] = f"{v['displayName']}: {s['submachine'].strip()}"

            behaviors = _convert_behaviors(s)
            if behaviors:
                v["behaviors"] = behaviors

            if has_regions:
                v["regions"] = []
                for r in s["regions"]:
                    if not isinstance(r, dict) or not isinstance(r.get("states"), list):
                        raise ModelError(Diagnostic.at("invalid-hierarchy", (), "Schema 1.0: region requires states array."))
                    rid = clean_id(r.get("id"), "region")
                    reg_dict: dict[str, Any] = {"id": rid, "vertices": [], "transitions": []}
                    if isinstance(r.get("name"), str) and r["name"].strip():
                        reg_dict["displayName"] = r["name"].strip()
                    child_scope: list[str] = []
                    for cs in r["states"]:
                        reg_dict["vertices"].append(convert_state(cs, child_scope))
                    for cp in r.get("pseudostates") or []:
                        reg_dict["vertices"].append(convert_pseudo(cp, child_scope))
                    for tr in r.get("transitions") or []:
                        pending_edges.append((reg_dict, tr, child_scope))
                    v["regions"].append(reg_dict)
            return v

        root_scope: list[str] = []
        root_region: dict[str, Any] = {"id": "root", "vertices": [], "transitions": []}
        for st in source["states"]:
            root_region["vertices"].append(convert_state(st, root_scope))
        for ps in source.get("pseudostates") or []:
            root_region["vertices"].append(convert_pseudo(ps, root_scope))
        for tr in source["transitions"]:
            pending_edges.append((root_region, tr, root_scope))

        all_vids = list(boxes.keys())

        def resolve_endpoint(raw_ep: object, pt: dict[str, Any], scope: list[str]) -> str:
            if isinstance(raw_ep, str) and raw_ep in raw_id_to_vertex:
                return raw_id_to_vertex[raw_ep]
            candidates = scope or all_vids
            if not candidates:
                raise ModelError(Diagnostic.at("invalid-endpoint", (), "Schema 1.0: cannot resolve transition without vertices."))
            best_scoped = min(candidates, key=lambda vid: _point_to_box_distance(float(pt["x"]), float(pt["y"]), boxes[vid]))
            if _point_to_box_distance(float(pt["x"]), float(pt["y"]), boxes[best_scoped]) <= 12.0:
                return best_scoped
            return min(all_vids, key=lambda vid: _point_to_box_distance(float(pt["x"]), float(pt["y"]), boxes[vid]))

        for reg_dict, tr, scope in pending_edges:
            if not isinstance(tr, dict) or not isinstance(tr.get("path"), list) or len(tr["path"]) < 2:
                raise ModelError(Diagnostic.at("invalid-input", (), "Schema 1.0: transition requires path with at least two points."))
            for pt in tr["path"]:
                if not isinstance(pt, dict) or not (_num(pt.get("x")) and _num(pt.get("y"))):
                    raise ModelError(Diagnostic.at("invalid-input", (), "Schema 1.0: transition path point needs numeric x and y."))
            eid = clean_id(tr.get("id"), "transition")
            src = resolve_endpoint(tr.get("source"), tr["path"][0], scope)
            tgt = resolve_endpoint(tr.get("target"), tr["path"][-1], scope)
            edge = {"id": eid, "sourceId": src, "targetId": tgt, **_convert_transition_fields(tr)}
            reg_dict["transitions"].append(edge)

        return build_model({"id": "schema1-model", "regions": [root_region]})
