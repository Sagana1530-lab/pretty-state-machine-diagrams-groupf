"""Process Algebra parser and opt-in hierarchical compiler outputting Group F 0.1.0-draft SMD models."""

from __future__ import annotations

import json
import re
from typing import Any

from .model import Diagnostic, InternalIdGenerator, Model, ModelError, PathParts, build_model

DEFAULT_PA_PREVIEW = {
    "hierarchy": "composite",
    "namedGroup": "entry-state",
    "parallel": "orthogonal",
    "parallelNames": "region",
    "regionCompletion": {"kind": "final"},
    "compositeCompletion": "unlabelled",
    "rootContinuation": {"kind": "simple", "name": "Ready"},
    "sequence": "continuation",
    "behaviorBinding": "entry-state",
    "attributeBinding": "entry-state",
    "guardedAlt": "ordered-pair",
    "zero": "dead-end",
}

PA_EXAMPLES: dict[str, Any] = {
    "pa-hierarchical": {
        "source": (
            '(["Operating"]: '
            '(["Motor Control"]: pseudo(initial: i1 . (["Active"]: entry(i2: i3 . C)))) '
            'par (["Monitoring"]: pseudo(initial: i4 . ((i5 . C) alt (i6 . C)))))'
        ),
        "metadata": {
            "preview": dict(DEFAULT_PA_PREVIEW),
            "interactions": {
                "i1": {},
                "i3": {"trigger": "stop"},
                "i4": {},
                "i5": {"trigger": "ok", "guard": "valid"},
                "i6": {"trigger": "retry"},
            },
            "behaviorText": {"i2": "initialize()"},
        },
    },
    "pa-alternative": {
        "source": "i1 . ((i2 . C) alt (i3 . C))",
        "metadata": {
            "preview": dict(DEFAULT_PA_PREVIEW),
            "interactions": {
                "i1": {"trigger": "start"},
                "i2": {"trigger": "success", "guard": "ready", "effect": "record()"},
                "i3": {"trigger": "retry"},
            },
        },
    },
}

_TOKEN_RE = re.compile(
    r'\s+|"(?:[^"\\\r\n]|\\["\\])*"|[A-Za-z_][A-Za-z0-9_]*|>>|[.(),\[\]:]|0|◉|©',
    re.UNICODE,
)
_CHAINS = {"alt", "par", ">>"}
_ATOMS = {"0", "◉", "C", "©"}
_SINGLE_PSEUDO = {"initial", "shallowH", "deepH", "join", "entryP", "exitP"}
_PSEUDO_TO_GROUPF = {
    "initial": "initial",
    "choice": "choice",
    "junction": "junction",
    "shallowH": "shallowHistory",
    "deepH": "deepHistory",
    "terminate": "terminate",
}


class UnresolvedPAError(ValueError):
    """Raised when PA uses unconfirmed OPEN semantics requiring a formal Converter."""


def inspect_pa(source: str, *, opaque_conditions: bool = False) -> dict[str, Any]:
    """Parse Process Algebra text into a syntax-only AST preserving spans."""
    if not isinstance(source, str) or len(source) > 50000:
        raise ModelError(Diagnostic.at("invalid-input", (), "Syntax: expected PA string <= 50000 characters."))
    tokens: list[dict[str, Any]] = []
    pos = 0
    while pos < len(source):
        m = _TOKEN_RE.match(source, pos)
        if not m:
            if not opaque_conditions:
                raise ModelError(Diagnostic.at("invalid-syntax", (), f"Syntax: unsupported lexeme at {pos + 1}", source_text=source))
            tokens.append({"value": source[pos], "start": pos, "end": pos + 1})
            pos += 1
            continue
        lex = m.group(0)
        if not lex.isspace():
            tokens.append({"value": lex, "start": pos, "end": m.end()})
        pos = m.end()
    tokens.append({"value": "<EOF>", "start": pos, "end": pos})

    k = 0

    def peek() -> str:
        return tokens[k]["value"]

    def fail(message: str) -> Any:
        raise ModelError(
            Diagnostic.at("invalid-syntax", (), f"Syntax: {message} at {tokens[k]['start'] + 1} ({peek()})", source_text=source)
        )

    def take(expected: str) -> dict[str, Any]:
        nonlocal k
        if peek() != expected:
            fail(f"expected {expected}")
        tok = tokens[k]
        k += 1
        return tok

    def node(kind: str, start: int, **fields: Any) -> dict[str, Any]:
        return {"kind": kind, "span": [start, tokens[k - 1]["end"]], **fields}

    def raw_list() -> list[str]:
        nonlocal k
        take("[")
        out: list[str] = []
        start = tokens[k]["start"]
        stack: list[str] = []
        in_single = False
        while peek() != "<EOF>":
            v = peek()
            if in_single:
                if v == "'" and (k == 0 or tokens[k - 1]["value"] != "\\"):
                    in_single = False
                k += 1
                continue
            if v == "'":
                in_single = True
                k += 1
                continue
            if not stack and v in (",", "]"):
                raw = source[start:tokens[k]["start"]].strip()
                if not raw:
                    fail("empty opaque condition")
                out.append(raw)
                k += 1
                if v == "]":
                    return out
                start = tokens[k]["start"]
                continue
            if v in ("(", "[", "{"):
                stack.append({ "(": ")", "[": "]", "{": "}" }[v])
            elif v in (")", "]", "}"):
                if not stack or stack.pop() != v:
                    fail("unbalanced opaque expression")
            k += 1
        fail("unterminated quoted string in opaque expression" if in_single else "missing closing bracket")
        return out

    def parse_name() -> str:
        nonlocal k
        if not peek().startswith('"'):
            fail("expected quoted name")
        val = tokens[k]["value"]
        k += 1
        return val

    def expression() -> dict[str, Any]:
        nonlocal k
        start = tokens[k]["start"]
        children = [state()]
        op = peek()
        if op not in _CHAINS:
            return children[0]
        guards: list[str] | None = None
        while peek() == op:
            k += 1
            if peek() == "[":
                if not opaque_conditions or op != "alt" or len(children) != 1:
                    fail("guarded alt requires confirmed condition grammar (O08/O12)")
                guards = raw_list()
                if len(guards) != 2:
                    fail("expected two opaque conditions in guarded alt")
            children.append(state())
        if peek() in _CHAINS:
            fail("mixed operators require explicit parentheses")
        extra = {"guards": guards} if guards is not None else {}
        return node("chain", start, operator=op, children=children, **extra)

    def state() -> dict[str, Any]:
        nonlocal k
        start = tokens[k]["start"]
        v = peek()
        if v in _ATOMS:
            k += 1
            return node("literal", start, value=v)
        if v == "(":
            k += 1
            names: list[str] = []
            attributes: list[dict[str, Any]] = []
            if peek() == "[":
                k += 1
                if peek() != "]":
                    while True:
                        if opaque_conditions and peek() in ("defer", "invariant"):
                            attr_type = tokens[k]["value"]
                            k += 1
                            values = raw_list()
                            if attr_type == "invariant" and len(values) != 1:
                                fail("invariant expects one opaque condition")
                            attributes.append({"type": attr_type, "values": values})
                        else:
                            names.append(parse_name())
                        if peek() != ",":
                            break
                        k += 1
                take("]")
                take(":")
            child = expression()
            take(")")
            extra = {"attributes": attributes} if attributes else {}
            return node("group", start, names=names, child=child, **extra)
        if v == "pseudo":
            k += 1
            take("(")
            ptype = peek()
            if ptype not in _SINGLE_PSEUDO and ptype not in ("terminate", "choice", "junction", "fork"):
                fail("unknown pseudostate")
            k += 1
            children: list[dict[str, Any]] = []
            if peek() == ":":
                if ptype == "terminate":
                    fail("terminate takes no continuation")
                k += 1
                children.append(expression())
                while peek() == ",":
                    if ptype in _SINGLE_PSEUDO:
                        fail("only one continuation allowed")
                    k += 1
                    children.append(expression())
            if ptype in ("choice", "junction", "fork") and len(children) < (2 if ptype == "fork" else 1):
                fail(f"missing {ptype} branches")
            take(")")
            return node("pseudo", start, type=ptype, children=children)
        if v == "ref":
            k += 1
            if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", peek()):
                fail("expected provisional reference identifier")
            ref_name = tokens[k]["value"]
            k += 1
            return node("ref", start, reference=ref_name)
        if v == "raise":
            k += 1
            take("[")
            event = parse_name()
            take("]")
            return node("raise", start, event=event)
        if v in ("entry", "exit", "do"):
            k += 1
            take("(")
            if re.match(r"^i\d+$", peek()) and tokens[k + 1]["value"] == ":":
                tok_start = tokens[k]["start"]
                tok_val = tokens[k]["value"]
                k += 1
                action = node("interaction", tok_start, value=tok_val)
            else:
                action = expression()
            take(":")
            nxt = expression()
            take(")")
            return node("behavior", start, type=v, action=action, next=nxt)
        if re.match(r"^i\d+$", v):
            interactions = [tokens[k]["value"]]
            k += 1
            while peek() == "seq":
                k += 1
                if not re.match(r"^i\d+$", peek()):
                    fail("expected provisional interaction identifier")
                interactions.append(tokens[k]["value"])
                k += 1
            operator = peek()
            if operator not in (".", "strict"):
                fail("expected . or strict")
            k += 1
            nxt = state()
            return node("prefix", start, interactions=interactions, operator=operator, next=nxt)
        return fail("unsupported construct or incomplete expression (O12)")

    ast = expression()
    take("<EOF>")
    return ast


class PAConverterAdapter:
    """Adapt G01 Process Algebra text or {source, metadata} into Group F 0.1.0-draft SMD JSON."""

    def adapt(self, source: object) -> Model:
        raw_mode = False
        if isinstance(source, str):
            raw_mode = True
            pa_source = source.lstrip("\ufeff").strip()
            metadata: dict[str, Any] = {"preview": dict(DEFAULT_PA_PREVIEW), "interactions": {}, "behaviorText": {}}
        elif isinstance(source, dict) and isinstance(source.get("source"), str):
            pa_source = source["source"]
            metadata = source.get("metadata") if isinstance(source.get("metadata"), dict) else {}
        else:
            raise ModelError(Diagnostic.at("invalid-input", (), "PA input must be a PA string or {source, metadata} object."))

        if not isinstance(metadata.get("preview"), dict):
            raise ModelError(Diagnostic.at("missing-field", ("metadata", "preview"), "Explicit preview profile required; official PA semantics are not confirmed."))

        ast = inspect_pa(pa_source, opaque_conditions=True)
        p = metadata["preview"]
        interactions = metadata.get("interactions") if isinstance(metadata.get("interactions"), dict) else {}
        behavior_text = metadata.get("behaviorText") if isinstance(metadata.get("behaviorText"), dict) else {}
        references = metadata.get("references") if isinstance(metadata.get("references"), dict) else {}

        ids = InternalIdGenerator(["pa-model", "root"])
        root_region: dict[str, Any] = {"id": "root", "vertices": [], "transitions": []}
        vertex_map: dict[str, dict[str, Any]] = {}
        region_map: dict[str, dict[str, Any]] = {"root": root_region}

        def fail(node: dict[str, Any], message: str, *, unresolved: bool = False) -> Any:
            pos = node["span"][0] + 1
            if unresolved and raw_mode:
                raise UnresolvedPAError(f"{message} at {pos} (OPEN). Requires confirmed external Converter rules.")
            raise ModelError(Diagnostic.at("unresolved-semantic" if unresolved else "invalid-input", (), f"PA: {message} at {pos} (OPEN).", source_text=pa_source))

        def add_vertex(reg_id: str, kind: str, **props: Any) -> str:
            vid = ids.allocate("vertex")
            v = {"id": vid, "kind": kind, **props}
            region_map[reg_id]["vertices"].append(v)
            vertex_map[vid] = v
            return vid

        def add_region(parent_id: str, display_name: str | None = None) -> str:
            rid = ids.allocate("region")
            reg: dict[str, Any] = {"id": rid, "vertices": [], "transitions": []}
            if display_name is not None and display_name.strip():
                reg["displayName"] = display_name
            vertex_map[parent_id]["regions"].append(reg)
            region_map[rid] = reg
            return rid

        def add_edge(reg_id: str, src: str, tgt: str, label: dict[str, str]) -> None:
            eid = ids.allocate("transition")
            tr: dict[str, Any] = {"id": eid, "sourceId": src, "targetId": tgt}
            if label.get("sourceInteractionId"):
                tr["sourceInteractionId"] = label["sourceInteractionId"]
            if label.get("trigger"):
                tr["triggers"] = [label["trigger"]]
            if label.get("guard"):
                tr["guard"] = label["guard"]
            if label.get("effect"):
                tr["effect"] = label["effect"]
            region_map[reg_id]["transitions"].append(tr)

        def label_for(node: dict[str, Any]) -> dict[str, str]:
            if len(node["interactions"]) != 1 or (
                node["operator"] != "." and not (node["operator"] == "strict" and p.get("strict") == "single-prefix")
            ):
                fail(node, "strict/seq interaction semantics O11 not selected", unresolved=True)
            key = node["interactions"][0]
            if key not in interactions:
                if raw_mode:
                    return {"sourceInteractionId": key, "trigger": key}
                fail(node, f"missing interaction metadata {key}")
            raw_l = interactions[key]
            if not isinstance(raw_l, dict):
                fail(node, f"invalid interaction metadata {key}")
            out: dict[str, str] = {"sourceInteractionId": key}
            for field in ("trigger", "guard", "effect"):
                if field in raw_l and isinstance(raw_l[field], str) and raw_l[field]:
                    out[field] = raw_l[field]
            return out

        def endpoint(spec: Any, reg_id: str, node: dict[str, Any]) -> str:
            if not isinstance(spec, dict) or spec.get("kind") not in ("simple", "final", "terminate"):
                fail(node, "explicit endpoint kind simple/final/terminate required")
            k_name = spec["kind"]
            if k_name == "final":
                return add_vertex(reg_id, "final")
            if k_name == "terminate":
                return add_vertex(reg_id, "pseudostate", pseudostateKind="terminate")
            props: dict[str, Any] = {}
            if "name" in spec:
                if not isinstance(spec["name"], str) or not spec["name"].strip():
                    fail(node, "invalid endpoint name")
                props["displayName"] = spec["name"]
            return add_vertex(reg_id, "state", **props)

        def group_name(node: dict[str, Any]) -> str | None:
            if len(node["names"]) > 1:
                fail(node, "multiple names have no confirmed binding O05")
            return json.loads(node["names"][0]) if node["names"] else None

        def reaches_c(node: dict[str, Any]) -> bool:
            knd = node["kind"]
            if knd == "literal":
                return node["value"] == "C"
            if knd in ("prefix", "behavior"):
                return reaches_c(node["next"])
            if knd == "group":
                return reaches_c(node["child"])
            if knd == "chain":
                if node["operator"] in (">>", "par"):
                    return all(reaches_c(c) for c in node["children"])
                return any(reaches_c(c) for c in node["children"])
            if knd == "pseudo":
                return any(reaches_c(c) for c in node["children"])
            if knd == "ref":
                return references.get(node["reference"], {}).get("completeToContinuation") is True
            return False

        def append_behavior(vertex: dict[str, Any], btype: str, text: str) -> None:
            behaviors = vertex.setdefault("behaviors", {})
            if btype == "invariant":
                behaviors["invariant"] = text
            else:
                behaviors[btype] = [*behaviors.get(btype, []), text]

        def prepend_behavior(vertex: dict[str, Any], btype: str, text: str) -> None:
            behaviors = vertex.setdefault("behaviors", {})
            behaviors[btype] = [text, *behaviors.get(btype, [])]

        def region_body(node: dict[str, Any], parent_id: str, name: str | None = None) -> str:
            reg_id = add_region(parent_id, name)
            end = endpoint(p.get("regionCompletion"), reg_id, node) if reaches_c(node) else None
            entry = emit(node, reg_id, end)
            if entry == end:
                fail(node, "empty region body requires approved semantics")
            return reg_id

        def composite(body: dict[str, Any], reg_id: str, cont: str | None, name: str | None = None) -> str:
            if p.get("hierarchy") != "composite":
                fail(body, "named group/par needs explicit hierarchy=composite profile O05/O09")
            props: dict[str, Any] = {"regions": []}
            if name is not None and name.strip():
                props["displayName"] = name
            cid = add_vertex(reg_id, "composite", **props)
            if body["kind"] == "chain" and body["operator"] == "par":
                if p.get("parallel") != "orthogonal":
                    fail(body, "par needs explicit parallel=orthogonal profile O09")
                for branch in body["children"]:
                    a = branch
                    r_name: str | None = None
                    if a["kind"] == "group" and a["names"]:
                        if a.get("attributes"):
                            fail(a, "parallel branch with both name and attributes has no confirmed binding O04/O05")
                        if p.get("parallelNames") != "region":
                            fail(a, "parallel branch name binding O05 requires parallelNames=region")
                        r_name = group_name(a)
                        a = a["child"]
                    region_body(a, cid, r_name)
            else:
                region_body(body, cid, None)
            if reaches_c(body):
                if p.get("compositeCompletion") != "unlabelled" or p.get("regionCompletion", {}).get("kind") != "final":
                    fail(body, "composite completion requires explicit final region endpoint and unlabelled policy O09")
                if not cont:
                    fail(body, "missing external continuation")
                add_edge(reg_id, cid, cont, {})
            return cid

        def emit_branches(node: dict[str, Any], src: str, reg_id: str, cont: str | None, guard: str | None = None) -> None:
            if node["kind"] == "group" and not node["names"] and not node.get("attributes"):
                emit_branches(node["child"], src, reg_id, cont, guard)
                return
            if node["kind"] == "chain" and node["operator"] == "alt" and not node.get("guards"):
                for child in node["children"]:
                    emit_branches(child, src, reg_id, cont, guard)
                return
            if node["kind"] != "prefix":
                fail(node, "alternative/pseudostate branch must start with interaction prefix")
            lbl = label_for(node)
            if guard is not None:
                if "guard" in lbl and lbl["guard"] != guard:
                    fail(node, "guard metadata conflicts with alt guard")
                lbl["guard"] = guard
            src_v = vertex_map[src]
            if src_v.get("pseudostateKind") == "initial":
                if raw_mode and ("trigger" in lbl or "guard" in lbl):
                    lbl.pop("trigger", None)
                    lbl.pop("guard", None)
                elif "trigger" in lbl or "guard" in lbl:
                    fail(node, "UML initial outgoing transition cannot have trigger or guard")
            if src_v.get("pseudostateKind") in ("choice", "junction") and "trigger" in lbl:
                fail(node, "choice/junction branch trigger not allowed in preview; use guard/effect")
            tgt = emit(node["next"], reg_id, cont)
            add_edge(reg_id, src, tgt, lbl)

        def emit(node: dict[str, Any], reg_id: str, cont: str | None) -> str:
            knd = node["kind"]
            if knd == "literal":
                if node["value"] == "C":
                    if not cont:
                        fail(node, "C requires explicit continuation")
                    return cont
                if node["value"] == "0" and p.get("zero") == "dead-end":
                    return add_vertex(reg_id, "state")
                fail(node, f"token {node['value']!r} requires confirmed semantics O01", unresolved=True)
            if knd == "prefix":
                start = add_vertex(reg_id, "state")
                emit_branches(node, start, reg_id, cont)
                return start
            if knd == "group":
                if node.get("attributes"):
                    if p.get("attributeBinding") != "entry-state":
                        fail(node, "defer/invariant binding requires entry-state profile O04")
                    stripped = {**node, "attributes": []}
                    vid = emit(stripped, reg_id, cont)
                    x = vertex_map[vid]
                    if vid == cont or x["kind"] not in ("state", "composite"):
                        fail(node, "attributes need a new ordinary or composite state")
                    for at in node["attributes"]:
                        if at["type"] == "defer":
                            for ev in at["values"]:
                                append_behavior(x, "defer", ev)
                        else:
                            append_behavior(x, "invariant", at["values"][0])
                    return vid
                if not node["names"]:
                    return emit(node["child"], reg_id, cont)
                name = group_name(node)
                if p.get("namedGroup") == "entry-state" and not (
                    node["child"]["kind"] == "chain" and node["child"]["operator"] == "par"
                ):
                    vid = emit(node["child"], reg_id, cont)
                    x = vertex_map[vid]
                    if vid == cont or x["kind"] not in ("state", "composite") or "displayName" in x:
                        fail(node, "name binding would rename continuation or overwrite name")
                    if name is not None and name.strip():
                        x["displayName"] = name
                    return vid
                if p.get("namedGroup") not in ("entry-state", "composite"):
                    fail(node, "named group needs explicit name binding O05")
                return composite(node["child"], reg_id, cont, name)
            if knd == "chain":
                op = node["operator"]
                if op == "alt":
                    start = add_vertex(reg_id, "state")
                    if node.get("guards"):
                        if p.get("guardedAlt") != "ordered-pair" or len(node["children"]) != 2 or len(node["guards"]) != 2:
                            fail(node, "guarded alt requires two-branch ordered-pair profile O08")
                        for c, g in zip(node["children"], node["guards"]):
                            emit_branches(c, start, reg_id, cont, g)
                    else:
                        for c in node["children"]:
                            emit_branches(c, start, reg_id, cont)
                    return start
                if op == "par":
                    return composite(node, reg_id, cont, None)
                if op == ">>":
                    if p.get("sequence") != "continuation":
                        fail(node, ">> needs explicit continuation profile O09")
                    if any(not reaches_c(c) for c in node["children"][:-1]):
                        fail(node, "non-completing sequence prefix has no confirmed continuation")
                    end = cont
                    for child in reversed(node["children"]):
                        end = emit(child, reg_id, end)
                    assert end is not None
                    return end
                fail(node, f"unknown chain operator {op}")
            if knd == "pseudo":
                ptype = node["type"]
                if ptype in ("entryP", "exitP", "fork", "join"):
                    fail(node, f"{ptype} requires explicit ownership/connectivity O10", unresolved=True)
                if ptype == "initial" and len(node["children"]) != 1:
                    fail(node, "initial requires one explicit outgoing branch in preview")
                g_pseudo = _PSEUDO_TO_GROUPF[ptype]
                pid = add_vertex(reg_id, "pseudostate", pseudostateKind=g_pseudo)
                for c in node["children"]:
                    emit_branches(c, pid, reg_id, cont)
                return pid
            if knd == "behavior":
                if p.get("behaviorBinding") != "entry-state":
                    fail(node, "behavior binding requires entry-state profile O03")
                vid = emit(node["next"], reg_id, cont)
                x = vertex_map[vid]
                if vid == cont or x["kind"] not in ("state", "composite"):
                    fail(node, "behavior target is not a new state")
                act_span = node["action"]["span"]
                key = pa_source[act_span[0]:act_span[1]]
                val = behavior_text.get(key)
                if not isinstance(val, str) or not val.strip():
                    if raw_mode:
                        val = key
                    else:
                        fail(node, f"missing explicit behavior display text for {key}")
                prepend_behavior(x, node["type"], val.strip())
                return vid
            if knd == "ref":
                ref_spec = references.get(node["reference"])
                if not isinstance(ref_spec, dict) or ref_spec.get("kind") != "submachine" or not isinstance(ref_spec.get("submachine"), str):
                    fail(node, "reference requires explicit submachine classification O02", unresolved=True)
                title = f"{ref_spec['name']}: {ref_spec['submachine']}" if isinstance(ref_spec.get("name"), str) and ref_spec["name"].strip() else f": {ref_spec['submachine']}"
                vid = add_vertex(reg_id, "state", displayName=title)
                if ref_spec.get("completeToContinuation") is True:
                    if not cont:
                        fail(node, "reference completion needs continuation")
                    add_edge(reg_id, vid, cont, {})
                return vid
            fail(node, f"unsupported semantic mapping {knd}", unresolved=True)
            return ""

        root_end = endpoint(p.get("rootContinuation"), "root", ast) if (reaches_c(ast) or p.get("rootContinuation")) else None
        entry = emit(ast, "root", root_end)
        if entry == root_end:
            fail(ast, "bare continuation is not a standalone diagram")
        if root_end and not any(tr["targetId"] == root_end for tr in root_region["transitions"]) and entry != root_end:
            root_region["vertices"] = [v for v in root_region["vertices"] if v["id"] != root_end]

        return build_model({"id": "pa-model", "regions": [root_region]})
