"""Build, validate, and serialize models using the shared SMD JSON schema."""

import json
import re
from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable, Literal

try:
    from jsonschema import Draft202012Validator
except ImportError:  # pragma: no cover - fallback active when jsonschema is not installed
    Draft202012Validator = None

SCHEMA_VERSION = "0.1.0-draft"
SCHEMA_PATH = Path(__file__).resolve().parents[2] / "schemas" / "smd-model.schema.json"
Model = dict[str, Any]
PathParts = tuple[str | int, ...]

CHILDREN = {
    "model": (("regions", "region"),),
    "region": (("vertices", "vertex"), ("transitions", "transition")),
    "vertex": (("regions", "region"),),
    "transition": (),
}


@dataclass(frozen=True)
class Diagnostic:
    code: str
    path: str
    message: str
    severity: Literal["error", "warning"] = "error"
    source_text: str | None = None

    @classmethod
    def at(
        cls, code: str, path: PathParts, message: str, *,
        severity: Literal["error", "warning"] = "error", source_text: str | None = None,
    ) -> "Diagnostic":
        pointer = "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in path)
        return cls(code, pointer, message, severity, source_text)


class ModelError(ValueError):
    def __init__(self, *diagnostics: Diagnostic):
        self.diagnostics = diagnostics
        super().__init__("\n".join(
            f"{item.code} at {item.path or '<root>'}: {item.message}" for item in diagnostics
        ))


class InternalIdGenerator:
    """Allocate IDs in traversal order, reserving supplied IDs up front."""

    def __init__(self, reserved: Iterable[str] = ()):
        self._reserved = set(reserved)
        self._counts: dict[str, int] = defaultdict(int)

    def allocate(self, role: str) -> str:
        while True:
            self._counts[role] += 1
            candidate = f"{role}-{self._counts[role]}"
            if candidate not in self._reserved:
                self._reserved.add(candidate)
                return candidate


@lru_cache(maxsize=1)
def _validator():
    if Draft202012Validator is None:
        return None
    return Draft202012Validator(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))


def _fallback_validate_schema(model: object) -> list[Diagnostic]:
    """Pure-Python validator matching smd-model.schema.json when jsonschema is absent."""
    issues: list[Diagnostic] = []

    def check_id(val: object, path: PathParts) -> None:
        if not isinstance(val, str) or not val or re.search(r"\s", val):
            issues.append(Diagnostic.at("invalid-id", path, "Expected non-empty ID without whitespace."))

    def check_display_name(val: object, path: PathParts) -> None:
        if not isinstance(val, str) or not re.search(r"\S", val):
            issues.append(Diagnostic.at("invalid-display-name", path, "displayName must contain non-whitespace text."))

    def check_raw_items(val: object, path: PathParts) -> None:
        if not isinstance(val, list) or not val:
            issues.append(Diagnostic.at("invalid-schema", path, "Expected non-empty array of strings."))
            return
        for idx, item in enumerate(val):
            if not isinstance(item, str) or not item:
                issues.append(Diagnostic.at("invalid-schema", (*path, idx), "Expected non-empty string."))

    def check_behaviors(val: object, path: PathParts) -> None:
        if not isinstance(val, dict) or not val:
            issues.append(Diagnostic.at("invalid-schema", path, "behaviors must be a non-empty object."))
            return
        allowed = {"entry", "exit", "do", "defer", "invariant"}
        for key, item in val.items():
            if key not in allowed:
                issues.append(Diagnostic.at("unknown-field", (*path, str(key)), f"Unexpected property {key!r}."))
            elif key == "invariant":
                if not isinstance(item, str) or not item:
                    issues.append(Diagnostic.at("invalid-schema", (*path, key), "Expected non-empty string."))
            else:
                check_raw_items(item, (*path, key))

    def check_region(reg: object, path: PathParts) -> None:
        if not isinstance(reg, dict):
            issues.append(Diagnostic.at("invalid-hierarchy", path, "Region must be an object."))
            return
        allowed = {"id", "displayName", "vertices", "transitions"}
        for key in reg:
            if key not in allowed:
                issues.append(Diagnostic.at("unknown-field", (*path, str(key)), f"Unexpected property {key!r}."))
        for req in ("id", "vertices", "transitions"):
            if req not in reg:
                issues.append(Diagnostic.at("missing-field", (*path, req), f"Required property {req!r} is absent."))
        if "id" in reg:
            check_id(reg["id"], (*path, "id"))
        if "displayName" in reg:
            check_display_name(reg["displayName"], (*path, "displayName"))
        if "vertices" in reg:
            if not isinstance(reg["vertices"], list):
                issues.append(Diagnostic.at("invalid-hierarchy", (*path, "vertices"), "Expected array."))
            else:
                for idx, v in enumerate(reg["vertices"]):
                    check_vertex(v, (*path, "vertices", idx))
        if "transitions" in reg:
            if not isinstance(reg["transitions"], list):
                issues.append(Diagnostic.at("invalid-hierarchy", (*path, "transitions"), "Expected array."))
            else:
                for idx, tr in enumerate(reg["transitions"]):
                    check_transition(tr, (*path, "transitions", idx))

    def check_vertex(v: object, path: PathParts) -> None:
        if not isinstance(v, dict):
            issues.append(Diagnostic.at("invalid-hierarchy", path, "Vertex must be an object."))
            return
        allowed = {"id", "displayName", "kind", "regions", "pseudostateKind", "behaviors"}
        for key in v:
            if key not in allowed:
                issues.append(Diagnostic.at("unknown-field", (*path, str(key)), f"Unexpected property {key!r}."))
        for req in ("id", "kind"):
            if req not in v:
                issues.append(Diagnostic.at("missing-field", (*path, req), f"Required property {req!r} is absent."))
        if "id" in v:
            check_id(v["id"], (*path, "id"))
        if "displayName" in v:
            check_display_name(v["displayName"], (*path, "displayName"))
        kind = v.get("kind")
        if kind not in ("state", "composite", "pseudostate", "final"):
            issues.append(Diagnostic.at("invalid-node-kind", (*path, "kind"), f"Invalid vertex kind {kind!r}."))
            return
        if kind == "state":
            for bad in ("regions", "pseudostateKind"):
                if bad in v:
                    issues.append(Diagnostic.at("invalid-hierarchy" if bad == "regions" else "invalid-node-kind", (*path, bad), f"Property {bad!r} is incompatible with vertex kind 'state'."))
        elif kind == "composite":
            if "pseudostateKind" in v:
                issues.append(Diagnostic.at("invalid-node-kind", (*path, "pseudostateKind"), "Property 'pseudostateKind' is incompatible with vertex kind 'composite'."))
            if "regions" not in v:
                issues.append(Diagnostic.at("missing-field", (*path, "regions"), "Required property 'regions' is absent."))
            elif not isinstance(v["regions"], list) or not v["regions"]:
                issues.append(Diagnostic.at("invalid-hierarchy", (*path, "regions"), "Composite requires at least one region."))
            else:
                for idx, r in enumerate(v["regions"]):
                    check_region(r, (*path, "regions", idx))
        elif kind == "pseudostate":
            for bad in ("regions", "behaviors"):
                if bad in v:
                    issues.append(Diagnostic.at("invalid-hierarchy" if bad == "regions" else "invalid-schema", (*path, bad), f"Property {bad!r} is incompatible with vertex kind 'pseudostate'."))
            if "pseudostateKind" not in v:
                issues.append(Diagnostic.at("missing-field", (*path, "pseudostateKind"), "Required property 'pseudostateKind' is absent."))
            elif v["pseudostateKind"] not in ("initial", "choice", "junction", "fork", "join", "shallowHistory", "deepHistory", "entryPoint", "exitPoint", "terminate"):
                issues.append(Diagnostic.at("invalid-node-kind", (*path, "pseudostateKind"), f"Invalid pseudostateKind {v['pseudostateKind']!r}."))
        elif kind == "final":
            for bad in ("pseudostateKind", "regions", "behaviors"):
                if bad in v:
                    issues.append(Diagnostic.at("invalid-hierarchy" if bad == "regions" else "invalid-node-kind" if bad == "pseudostateKind" else "invalid-schema", (*path, bad), f"Property {bad!r} is incompatible with vertex kind 'final'."))
        if "behaviors" in v and kind in ("state", "composite"):
            check_behaviors(v["behaviors"], (*path, "behaviors"))

    def check_transition(tr: object, path: PathParts) -> None:
        if not isinstance(tr, dict):
            issues.append(Diagnostic.at("invalid-hierarchy", path, "Transition must be an object."))
            return
        allowed = {"id", "sourceId", "targetId", "triggers", "guard", "effect", "sourceText", "sourceInteractionId"}
        for key in tr:
            if key not in allowed:
                issues.append(Diagnostic.at("unknown-field", (*path, str(key)), f"Unexpected property {key!r}."))
        for req in ("id", "sourceId", "targetId"):
            if req not in tr:
                issues.append(Diagnostic.at("missing-field", (*path, req), f"Required property {req!r} is absent."))
            else:
                check_id(tr[req], (*path, req))
        if "triggers" in tr:
            check_raw_items(tr["triggers"], (*path, "triggers"))
        for txt in ("guard", "effect", "sourceText"):
            if txt in tr and (not isinstance(tr[txt], str) or not tr[txt]):
                issues.append(Diagnostic.at("invalid-schema", (*path, txt), f"Expected non-empty string for {txt!r}."))
        if "sourceInteractionId" in tr:
            check_id(tr["sourceInteractionId"], (*path, "sourceInteractionId"))

    if not isinstance(model, dict):
        issues.append(Diagnostic.at("invalid-schema", (), "Model must be a JSON object."))
        return issues
    for key in model:
        if key not in ("schemaVersion", "id", "displayName", "regions"):
            issues.append(Diagnostic.at("unknown-field", (str(key),), f"Unexpected property {key!r}."))
    for req in ("schemaVersion", "id", "regions"):
        if req not in model:
            issues.append(Diagnostic.at("missing-field", (req,), f"Required property {req!r} is absent."))
    if "schemaVersion" in model and model["schemaVersion"] != SCHEMA_VERSION:
        issues.append(Diagnostic.at("invalid-schema", ("schemaVersion",), f"Expected schemaVersion {SCHEMA_VERSION!r}."))
    if "id" in model:
        check_id(model["id"], ("id",))
    if "displayName" in model:
        check_display_name(model["displayName"], ("displayName",))
    if "regions" in model:
        if not isinstance(model["regions"], list) or not model["regions"]:
            issues.append(Diagnostic.at("invalid-hierarchy", ("regions",), "Model requires at least one region."))
        else:
            for idx, r in enumerate(model["regions"]):
                check_region(r, ("regions", idx))
    return issues


def _elements(
    value: object,
    role: str = "model",
    path: PathParts = (),
    ancestors: frozenset[int] = frozenset(),
):
    """Walk recognized containers. The schema validator reports malformed shapes."""
    if not isinstance(value, dict):
        return
    if id(value) in ancestors:
        raise ModelError(Diagnostic.at("invalid-hierarchy", path, "Circular model containment."))
    yield role, path, value
    ancestors = ancestors | {id(value)}
    for field, child_role in CHILDREN[role]:
        children = value.get(field)
        if isinstance(children, list):
            for index, child in enumerate(children):
                yield from _elements(child, child_role, (*path, field, index), ancestors)


def _shape_error(path: PathParts, message: str) -> Diagnostic:
    field = path[-1] if path else None
    code = {
        "regions": "invalid-hierarchy",
        "vertices": "invalid-hierarchy",
        "transitions": "invalid-hierarchy",
        "kind": "invalid-node-kind",
        "pseudostateKind": "invalid-node-kind",
        "displayName": "invalid-display-name",
        "id": "invalid-id",
    }.get(field, "invalid-schema")
    return Diagnostic.at(code, path, message)


def _schema_diagnostics(error):
    path = tuple(error.absolute_path)
    if error.validator == "oneOf" and isinstance(error.instance, dict):
        # Report errors for the declared vertex kind instead of errors from every alternative.
        kind = error.instance.get("kind")
        for index, variant in enumerate(error.validator_value):
            if variant["properties"]["kind"]["const"] == kind:
                for field, rule in variant["properties"].items():
                    if rule is False and field in error.instance:
                        yield _shape_error(
                            (*path, field),
                            f"Property {field!r} is incompatible with vertex kind {kind!r}.",
                        )
                for cause in error.context:
                    if cause.schema_path[0] == index and cause.schema is not False:
                        yield from _schema_diagnostics(cause)
                return
        return  # The enum and required properties already report an absent or invalid kind.
    if error.validator == "required":
        for field in error.validator_value:
            if field not in error.instance:
                yield Diagnostic.at("missing-field", (*path, field), f"Required property {field!r} is absent.")
        return
    if error.validator == "additionalProperties":
        for field in error.instance:
            if field not in error.schema["properties"]:
                yield Diagnostic.at("unknown-field", (*path, str(field)), f"Unexpected property {field!r}.")
        return
    yield _shape_error(path, error.message)


def _validate(model: object, elements) -> None:
    validator = _validator()
    if validator is not None:
        diagnostics = dict.fromkeys(
            item for error in validator.iter_errors(model) for item in _schema_diagnostics(error)
        )
    else:
        diagnostics = dict.fromkeys(_fallback_validate_schema(model))
    if diagnostics:
        raise ModelError(*diagnostics)

    ids: dict[str, PathParts] = {}
    vertex_ids: set[str] = set()
    for role, path, element in elements:
        element_id = element["id"]
        id_path = (*path, "id")
        if element_id in ids:
            earlier = Diagnostic.at("duplicate-id", ids[element_id], "").path
            diagnostics[Diagnostic.at(
                "duplicate-id", id_path, f"ID {element_id!r} already occurs at {earlier}."
            )] = None
        else:
            ids[element_id] = id_path
        if role == "vertex":
            vertex_ids.add(element_id)

    for role, path, element in elements:
        if role == "transition":
            for field in ("sourceId", "targetId"):
                target = element[field]
                if target not in vertex_ids:
                    diagnostics[Diagnostic.at(
                        "invalid-endpoint", (*path, field),
                        f"Transition endpoint {target!r} does not identify a vertex in this model.",
                    )] = None
    if diagnostics:
        raise ModelError(*diagnostics)


def validate_model(model: object, *, uml: bool = False) -> tuple[Diagnostic, ...] | None:
    """Validate the transport contract, optionally applying UML 2.5.1 checks.

    With UML checks enabled, return warnings or raise ModelError containing
    the UML errors and any accompanying warnings.
    """
    try:
        elements = list(_elements(model))
        _validate(model, elements)
        if uml:
            from .uml import uml_diagnostics

            diagnostics = uml_diagnostics(elements)
            if any(item.severity == "error" for item in diagnostics):
                raise ModelError(*diagnostics)
            return diagnostics
    except RecursionError as error:
        raise ModelError(Diagnostic.at("invalid-hierarchy", (), "Model nesting exceeds Python's limit.")) from error


def _copy_draft(value: object, path: PathParts, active: set[int]) -> Any:
    # JSON containers have value semantics. A reused Python template is one
    # independent occurrence per position, unless an explicit ID says otherwise.
    if not isinstance(value, (dict, list)):
        return deepcopy(value)
    identity = id(value)
    if identity in active:
        raise ModelError(Diagnostic.at("invalid-hierarchy", path, "Circular model containment."))
    active.add(identity)
    try:
        if isinstance(value, dict):
            return {key: _copy_draft(child, (*path, str(key)), active) for key, child in value.items()}
        return [_copy_draft(child, (*path, index), active) for index, child in enumerate(value)]
    finally:
        active.remove(identity)


def build_model(draft: object) -> Model:
    """Copy an authored draft, assign missing IDs, and return the validated model.

    Transition endpoints refer to explicitly supplied vertex IDs. Reserving
    endpoint text avoids binding a misspelled endpoint to a generated ID.
    """
    try:
        model = _copy_draft(draft, (), set())
        if not isinstance(model, dict):
            validate_model(model)
        model.setdefault("schemaVersion", SCHEMA_VERSION)
        elements = list(_elements(model))

        reserved = {obj["id"] for _, _, obj in elements if isinstance(obj.get("id"), str)}
        reserved.update(
            obj[field]
            for role, _, obj in elements if role == "transition"
            for field in ("sourceId", "targetId") if isinstance(obj.get(field), str)
        )
        ids = InternalIdGenerator(reserved)
        for role, _, element in elements:
            if "id" not in element:
                element["id"] = ids.allocate(role)
        _validate(model, elements)
        return model
    except RecursionError as error:
        raise ModelError(Diagnostic.at("invalid-hierarchy", (), "Model nesting exceeds Python's limit.")) from error


def serialize_model(model: object) -> str:
    """Validate and return reproducible UTF-8 JSON text with a final newline."""
    validate_model(model)
    try:
        text = json.dumps(model, indent=2, ensure_ascii=False, sort_keys=True, allow_nan=False)
        text.encode("utf-8")
    except (TypeError, ValueError, UnicodeError, RecursionError) as error:
        raise ModelError(Diagnostic.at("invalid-json", (), str(error))) from error
    return text + "\n"
