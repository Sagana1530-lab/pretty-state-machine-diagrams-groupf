"""Validated, atomic editor transactions shared by native and browser Python."""

from copy import deepcopy
from dataclasses import asdict
from math import isfinite

from src.geometry import behavior_lines, box, rect, stroke_box, text_width, transition_text
from src.layout.budget import SearchBudget
from src.layout.editor import _link_paths, _reframe, validate_scene, validate_locks, edit_layout
from src.layout.engine import LayoutError, _Placement, _label_size
from src.layout.quality import model_index
from src.layout.routing import overlap, hits_box
from src.layout.spatial import Occupancy
from src.renderer import render

from .pipeline import InputError, prepare_model, load_json


def index_model(model):
    elements, owners, parents = {}, {}, {}

    def visit(region, parent=None):
        elements[region["id"]] = region
        parents[region["id"]] = parent
        for field in ("vertices", "transitions"):
            for item in region[field]:
                elements[item["id"]] = item
                owners[item["id"]] = region
                for child in item.get("regions", ()):
                    visit(child, item["id"])

    for region in model["regions"]:
        visit(region)
    return elements, owners, parents


def number(value):
    if type(value) not in (float, int) or not isfinite(value) or abs(value)>1e7:
        raise InputError("A finite editor coordinate within 10,000,000 is required.")
    return value


def checked_box(value):
    if not isinstance(value, dict) or set(value)!={"x","y","width","height"}:
        raise InputError("A box needs x, y, width and height.")
    result = {key:number(item) for key,item in value.items()}
    if result["width"]<=0 or result["height"]<=0:
        raise InputError("Box dimensions must be positive.")
    return result


def fresh_id(elements, prefix):
    i = 1
    while f"{prefix}-{i}" in elements:
        i += 1
    key = f"{prefix}-{i}"
    elements[key] = {}
    return key


def put_label(placement, text):
    if not text:
        placement.pop("labelBounds", None)
        return
    w,h = _label_size(text)
    bounds = placement["bounds"]
    placement["labelBounds"] = box(bounds["x"]+(bounds["width"]-w)/2,bounds["y"]+5,w,h)


def put_node_label(vertex, placement):
    put_label(placement,vertex.get("displayName"))
    label=placement.get("labelBounds")
    if label and vertex["kind"]=="composite":
        label["y"]=placement["bounds"]["y"]-label["height"]/2
    elif label and vertex["kind"] in ("pseudostate","final"):
        label["y"]=placement["bounds"]["y"]+placement["bounds"]["height"]+4


def fit_text(vertex, placement, *, explicit=False):
    b = placement["bounds"]
    name = vertex.get("displayName", "")
    minimum_w = max(100, _label_size(name)[0] if name else 0,
                    max((text_width(line,9.5)+20 for line in behavior_lines(vertex)),default=0))
    minimum_h = max(48, (_label_size(name)[1]+16 if name else 16)+
                    (len(behavior_lines(vertex))*13+14 if behavior_lines(vertex) else 0))
    if explicit and (b["width"]+1e-6<minimum_w or b["height"]+1e-6<minimum_h):
        raise InputError(f"State needs at least {minimum_w:g} × {minimum_h:g} for its text.")
    b["width"],b["height"] = max(b["width"],minimum_w),max(b["height"],minimum_h)
    put_node_label(vertex,placement)


def resize_regions(vertex, geometry, previous, options, model):
    """Stretch the owner's editing space without re-laying out its children."""
    bounds=geometry["nodes"][vertex["id"]]["bounds"]
    horizontal=options.direction=="horizontal"
    placement=_Placement(model,options)
    for index,region in enumerate(vertex["regions"]):
        part=geometry["regions"][region["id"]]
        old=deepcopy(part["bounds"])
        b=part["bounds"]
        cross,extent=("x","width") if horizontal else ("y","height")
        along,length=("y","height") if horizontal else ("x","width")
        b[cross]=bounds[cross]+old[cross]-previous[cross]
        b[extent]=old[extent]+bounds[extent]-previous[extent]
        if index==0:
            b[along]=bounds[along]+old[along]-previous[along]
            b[length]-=b[along]-old[along]
        if index==len(vertex["regions"])-1:
            b[length]+=bounds[along]+bounds[length]-previous[along]-previous[length]
        if min(b["width"],b["height"])<=0:
            raise InputError("A Composite resize must leave positive Region space.")
        decoration=placement.region_decoration(region,b["x"],b["y"],b["width"],b["height"],index>0)
        part.clear()
        part.update(decoration)
        for child in region["vertices"]:
            if child.get("pseudostateKind") not in ("entryPoint","exitPoint"):
                continue
            node=geometry["nodes"][child["id"]]
            center={axis:node["bounds"][axis]+node["bounds"][dim]/2 for axis,dim in (("x","width"),("y","height"))}
            sides=[("x",previous["x"],bounds["x"]),("x",previous["x"]+previous["width"],bounds["x"]+bounds["width"]),
                   ("y",previous["y"],bounds["y"]),("y",previous["y"]+previous["height"],bounds["y"]+bounds["height"])]
            axis,old_edge,new_edge=min(sides,key=lambda side:abs(center[side[0]]-side[1]))
            for field in ("bounds","labelBounds"):
                if field in node:
                    node[field][axis]+=new_edge-old_edge


def grow_composite_header(previous, vertex, model, geometry):
    def header(v):
        return 34+13*len(behavior_lines(v))+max(0,(_label_size(v.get("displayName",""))[1] if v.get("displayName") else 0)-20)
    delta=max(0,header(vertex)-header(previous))
    if not delta:
        return
    key=vertex["id"]
    _,ancestors,regions,_=model_index(model)
    geometry["nodes"][key]["bounds"]["height"]+=delta
    for group,paths in (("nodes",ancestors),("regions",regions)):
        for identifier,path in paths.items():
            if key not in path:
                continue
            part=geometry[group][identifier]
            for field in ("bounds","labelBounds"):
                if field in part:
                    part[field]["y"]+=delta
            for segment in part.get("separatorSegments",()):
                for point in segment:
                    point["y"]+=delta


def validate_operation(operation):
    required={"properties":{"id","patch"},"resize":{"id","bounds"},"route":{"id","points"},
              "label":{"id","bounds"},"move":{"moves"},"create":{"regionId","element"},
              "delete":{"ids"},"duplicate":{"ids"},"paste":{"ids","model","layout","regionId"},"addRegion":{"id"},
              "replaceModel":set(),"replaceLayout":set(),"autoLabel":{"id"}}
    if not isinstance(operation,dict) or not isinstance(operation.get("type"),str):
        raise InputError("An editor operation needs a type.")
    kind=operation["type"]
    if kind not in required or required[kind]-set(operation):
        raise InputError(f"Missing fields or unsupported editor operation {kind!r}.")
    if kind in ("replaceModel","replaceLayout") and not ("text" in operation or kind[7:].lower() in operation):
        raise InputError("A replacement needs a JSON text or document.")
    for field in ("id","regionId"):
        if field in operation and not isinstance(operation[field],str):
            raise InputError(f"{field} must be a string ID.")
    if "ids" in operation and (not isinstance(operation["ids"],list) or not operation["ids"] or
                               any(not isinstance(value,str) for value in operation["ids"])):
        raise InputError("Select a nonempty list of string IDs.")
    if "offset" in operation and not isinstance(operation["offset"],dict):
        raise InputError("A copy offset needs x and y coordinates.")


def validate_provenance(value):
    if not isinstance(value,dict) or any(not isinstance(key,str) or not isinstance(item,dict) or
        set(item)-{"sourceText","sourceInteractionId"} or any(not isinstance(text,str) for text in item.values())
        for key,item in value.items()):
        raise InputError("Provenance must map IDs to original source strings.")


def validate_saved_view(view, geometry):
    if not isinstance(view,dict) or set(view)!={"center","scale","fitOnResize","selected","focused"}:
        raise InputError("Invalid saved camera or selection fields.")
    center=view["center"]
    if not isinstance(center,dict) or set(center)!={"x","y"}:
        raise InputError("A saved camera center needs x and y.")
    for value in (*center.values(),view["scale"]):
        number(value)
    if view["scale"]<=0 or type(view["fitOnResize"]) is not bool:
        raise InputError("Invalid saved camera scale or resize mode.")
    selected=view["selected"]
    if not isinstance(selected,list) or any(not isinstance(key,str) or key not in geometry["nodes"] for key in selected):
        raise InputError("A saved selection must reference States.")
    focused=view["focused"]
    if focused is not None and (not isinstance(focused,dict) or set(focused)!={"id","edge"} or
        type(focused["edge"]) is not bool or not isinstance(focused["id"],str) or
        focused["id"] not in geometry["edges" if focused["edge"] else "nodes"]):
        raise InputError("Invalid saved focus reference.")


def containing_owner(model, source, target):
    _, owners, parents = index_model(model)

    def chain(key):
        region = owners[key]
        path = [region]
        while parents[region["id"]]:
            region = owners[parents[region["id"]]]
            path.append(region)
        return path

    a,b = chain(source),chain(target)
    return next((r for r in a if any(s["id"]==r["id"] for s in b)),a[-1])


def preview_delete(model, identifiers):
    if not isinstance(identifiers,list) or any(not isinstance(key,str) for key in identifiers):
        raise InputError("Deletion needs a list of string IDs.")
    elements,_,_ = index_model(model)
    removed = set()

    def visit(item):
        removed.add(item["id"])
        for region in item.get("regions",()):
            removed.add(region["id"])
            for vertex in region["vertices"]:
                visit(vertex)
            removed.update(edge["id"] for edge in region["transitions"])

    for key in identifiers:
        if key not in elements or "vertices" in elements[key]:
            raise InputError("Select existing States or Transitions to delete.")
        visit(elements[key])
    removed.update(key for key,item in elements.items() if "sourceId" in item and
                   (item["sourceId"] in removed or item["targetId"] in removed))
    return sorted(removed)


def transaction(model, geometry, operations, *, options, locked=None, timeout=8, provenance=None,
                max_vertices=500,max_edges=1200):
    validate_scene(model,geometry,timeout=timeout)
    locked = locked or {}
    validate_locks(geometry,locked)
    if not isinstance(operations,list) or not 1<=len(operations)<=100:
        raise InputError("Use one to 100 editor operations.")
    for operation in operations:
        validate_operation(operation)
    if len(operations)>1 and any(operation["type"] in ("replaceModel","replaceLayout") for operation in operations):
        raise InputError("Apply a JSON replacement as a standalone transaction or import a full Workspace.")
    model, geometry = deepcopy(model),deepcopy(geometry)
    provenance = deepcopy({} if provenance is None else provenance)
    validate_provenance(provenance)
    changed, affected, manual_edges, created = set(),set(),{},[]
    source_layout = deepcopy(geometry)
    source_elements,_,_=index_model(deepcopy(model))
    for operation in operations:
        validate_operation(operation)
        elements,owners,parents = index_model(model)
        allocated={**elements,model["id"]:{}}
        kind,key = operation.get("type"),operation.get("id")
        if kind=="replaceModel":
            replacement=load_json(operation["text"]) if "text" in operation else operation["model"]
            model,_ = prepare_model(replacement,input_format="smd",max_vertices=max_vertices,max_edges=max_edges)
            continue
        if kind=="replaceLayout":
            replacement=load_json(operation["text"]) if "text" in operation else operation["layout"]
            validate_scene(model,replacement,timeout=timeout)
            validate_locks(replacement,locked)
            geometry = deepcopy(replacement)
            continue
        if kind=="move":
            edited=edit_layout(model,geometry,operation["moves"],locked=locked,options=options,timeout=timeout)
            geometry=edited.layout
            continue
        if kind in ("properties","resize","route","label","autoLabel"):
            if key not in elements:
                raise InputError("The selected object no longer exists.")
            item=elements[key]
            if kind=="properties":
                previous=deepcopy(item)
                patch=operation.get("patch")
                allowed={"triggers","guard","effect","sourceId","targetId"} if "sourceId" in item else (
                    {"displayName"} if "vertices" in item else {"displayName","behaviors","pseudostateKind"})
                if not isinstance(patch,dict) or set(patch)-allowed:
                    raise InputError("Unknown or immutable property.")
                if "sourceId" in item and set(patch)&{"triggers","guard","effect"}:
                    source = {k:item[k] for k in ("sourceText","sourceInteractionId") if k in item}
                    if source:
                        provenance.setdefault(key,source)
                    item.pop("sourceText",None)
                for field,value in patch.items():
                    if value is None:
                        item.pop(field,None)
                    else:
                        item[field]=deepcopy(value)
                prepare_model(model,input_format="smd",max_vertices=max_vertices,max_edges=max_edges)
                changed.add(key)
                if "sourceId" in item:
                    affected.add(key)
                    if set(patch)&{"sourceId","targetId"}:
                        if any(not isinstance(item.get(end),str) or item[end] not in owners or "sourceId" in elements[item[end]] for end in ("sourceId","targetId")):
                            raise InputError("A Transition endpoint must reference a State.")
                        owner=containing_owner(model,item["sourceId"],item["targetId"])
                        if owner["id"]!=owners[key]["id"]:
                            owners[key]["transitions"].remove(item)
                            owner["transitions"].append(item)
                elif "vertices" not in item:
                    if item["kind"] in ("state","composite"):
                        fit_text(item,geometry["nodes"][key])
                        if item["kind"]=="composite":
                            grow_composite_header(previous,item,model,geometry)
                    else:
                        put_node_label(item,geometry["nodes"][key])
                else:
                    bounds=geometry["regions"][key]["bounds"]
                    parent=parents[key]
                    divider=bool(parent and elements[parent]["regions"].index(item)>0)
                    geometry["regions"][key]=_Placement(model,options).region_decoration(item,
                        bounds["x"],bounds["y"],bounds["width"],bounds["height"],divider)
            elif kind=="resize":
                if key in locked:
                    raise InputError("Unlock the State before resizing.")
                if item.get("kind") not in ("state","composite"):
                    raise InputError("Only State and Composite State support resizing.")
                bounds=checked_box(operation.get("bounds"))
                previous=geometry["nodes"][key]["bounds"]
                geometry["nodes"][key]["bounds"]=bounds
                fit_text(item,geometry["nodes"][key],explicit=True)
                if item["kind"]=="composite":
                    resize_regions(item,geometry,previous,options,model)
                changed.add(key)
            elif kind=="route":
                if "sourceId" not in item:
                    raise InputError("Select a Transition to route.")
                points=operation.get("points")
                if not isinstance(points,list) or not 2<=len(points)<=100:
                    raise InputError("A route needs two to 100 points.")
                route=[]
                for p in points:
                    if not isinstance(p,dict) or set(p)!={"x","y"}:
                        raise InputError("Route points need x and y.")
                    p={axis:number(value) for axis,value in p.items()}
                    if not route or p!=route[-1]:
                        route.append(p)
                if len(route)<2 or any(a["x"]!=b["x"] and a["y"]!=b["y"] for a,b in zip(route,route[1:])):
                    raise InputError("Transition paths must be orthogonal.")
                manual_edges.setdefault(key,deepcopy(geometry["edges"][key]))["points"]=route
            elif kind=="autoLabel":
                if "sourceId" not in item or not transition_text(item):
                    raise InputError("Select a labeled Transition.")
                placement=_Placement(model,options)
                placement.nodes,placement.regions=geometry["nodes"],geometry["regions"]
                for identifier in placement.vertices:
                    placement.size_vertex(identifier)
                occupancy=Occupancy()
                for identifier,path in geometry["edges"].items():
                    occupancy.add(identifier,placement._segments(path["points"]))
                occupied=[part["labelBounds"] for group in ("nodes","regions","edges")
                          for identifier,part in geometry[group].items() if identifier!=key and "labelBounds" in part]
                dividers=[stroke_box(a,b) for part in geometry["regions"].values() for a,b in part.get("separatorSegments",())]
                label=placement._label(item,geometry["edges"][key]["points"],occupied,dividers,occupancy)
                manual_edges.setdefault(key,deepcopy(geometry["edges"][key]))["labelBounds"]=label
            else:
                if "sourceId" not in item or not transition_text(item):
                    raise InputError("Select a labeled Transition.")
                label=checked_box(operation.get("bounds"))
                original=geometry["edges"][key].get("labelBounds")
                if not original or label["width"]<original["width"] or label["height"]<original["height"]:
                    raise InputError("Label size must contain the text.")
                manual_edges.setdefault(key,deepcopy(geometry["edges"][key]))["labelBounds"]=label
        elif kind=="addRegion":
            item=elements.get(key)
            if not item or item.get("kind")!="composite":
                raise InputError("Select a Composite State to add an Orthogonal Region.")
            if key in locked:
                raise InputError("Unlock the Composite before adding a Region.")
            rid=fresh_id(allocated,"region")
            region={"id":rid,"vertices":[],"transitions":[]}
            old=geometry["regions"][item["regions"][-1]["id"]]["bounds"]
            b=geometry["nodes"][key]["bounds"]
            horizontal=options.direction=="horizontal"
            dimension="height" if horizontal else "width"
            length=120
            b[dimension]+=length
            x=old["x"] if horizontal else old["x"]+old["width"]
            y=old["y"]+old["height"] if horizontal else old["y"]
            item["regions"].append(region)
            placement=_Placement(model,options)
            geometry["regions"][rid]=placement.region_decoration(region,x,y,
                old["width"] if horizontal else length,length if horizontal else old["height"],True)
            created.append(rid)
            changed.add(key)
            put_node_label(item,geometry["nodes"][key])
        elif kind=="create":
            owner=elements.get(operation.get("regionId"))
            if not owner or "vertices" not in owner:
                raise InputError("Select a destination Region.")
            item=deepcopy(operation.get("element",{}))
            if not isinstance(item,dict) or set(item)&{"id","regions"}:
                raise InputError("The editor allocates IDs and Composite Regions.")
            key=fresh_id(allocated,"transition" if "sourceId" in item else "state")
            item["id"]=key
            created.append(key)
            if "sourceId" in item:
                if any(not isinstance(item.get(end),str) or item[end] not in owners or
                       elements[item[end]].get("kind") is None for end in ("sourceId","targetId")):
                    raise InputError("Choose two existing States.")
                owner=containing_owner(model,item["sourceId"],item["targetId"])
                owner["transitions"].append(item)
                affected.add(key)
            else:
                if item.get("kind")=="composite":
                    rid=fresh_id(allocated,"region")
                    item["regions"]=[{"id":rid,"vertices":[],"transitions":[]}]
                owner["vertices"].append(item)
                prepare_model(model,input_format="smd",max_vertices=max_vertices,max_edges=max_edges)
                x,y=(number(operation.get(axis,0)) for axis in ("x","y"))
                placement=_Placement(model,options)
                w,h=placement.size_vertex(key)
                placement.place_vertex(key,x,y,w,h)
                if item.get("pseudostateKind") in ("entryPoint","exitPoint"):
                    parent=parents[owner["id"]]
                    if not parent:
                        raise InputError("A connection point belongs to a Composite State Region.")
                    u,v,r,b=rect(geometry["nodes"][parent]["bounds"])
                    side=min((("x",u),("x",r),("y",v),("y",b)),key=lambda p:abs((x if p[0]=="x" else y)-p[1]))
                    cx,cy=max(u,min(r,x)),max(v,min(b,y))
                    if side[0]=="x":
                        cx=side[1]
                    else:
                        cy=side[1]
                    glyph=placement.nodes[key]["bounds"]
                    dx,dy=cx-glyph["x"]-glyph["width"]/2,cy-glyph["y"]-glyph["height"]/2
                    for field in ("bounds","labelBounds"):
                        if field in placement.nodes[key]:
                            placement.nodes[key][field]["x"]+=dx
                            placement.nodes[key][field]["y"]+=dy
                geometry["nodes"].update(placement.nodes)
                geometry["regions"].update(placement.regions)
                changed.add(key)
        elif kind=="delete":
            removed=preview_delete(model,operation.get("ids",[]))
            if set(removed)&set(locked):
                raise InputError("Unlock selected States and descendants before deleting.")
            for region in [item for item in elements.values() if "vertices" in item]:
                region["vertices"][:]=[v for v in region["vertices"] if v["id"] not in removed]
                region["transitions"][:]=[v for v in region["transitions"] if v["id"] not in removed]
            for group in ("nodes","edges","regions"):
                geometry[group]={k:v for k,v in geometry[group].items() if k not in removed}
            for identifier in removed:
                provenance.pop(identifier,None)
        elif kind in ("duplicate","paste"):
            ids=operation.get("ids",[])
            source=model
            copy_geometry=deepcopy(geometry)
            if kind=="paste":
                source,_=prepare_model(operation.get("model"),input_format="smd",max_vertices=max_vertices,max_edges=max_edges)
                copy_geometry=operation.get("layout")
                validate_scene(source,copy_geometry,timeout=timeout)
                if operation.get("regionId") not in elements or "vertices" not in elements[operation["regionId"]]:
                    raise InputError("Select a destination Region for pasting.")
            vertices,ancestors,_,edges=model_index(source)
            if not ids or any(key not in vertices for key in ids):
                raise InputError("Select States to duplicate.")
            roots=[key for key in ids if not set(ancestors[key])&set(ids)]
            dx,dy=(number(operation.get("offset",{}).get(axis,80)) for axis in ("x","y"))
            remap={}
            copies=[]
            for key in roots:
                duplicate=deepcopy(vertices[key])
                pending=[duplicate]
                while pending:
                    current=pending.pop()
                    old=current["id"]
                    remap[old]=fresh_id(allocated,"copy")
                    current["id"]=remap[old]
                    for region in current.get("regions",()):
                        rid=region["id"]
                        remap[rid]=fresh_id(allocated,"region")
                        region["id"]=remap[rid]
                        pending.extend(region["vertices"])
                copies.append((key,duplicate))
            for old,new in list(remap.items()):
                for group in ("nodes","regions"):
                    if old in copy_geometry[group]:
                        part=deepcopy(copy_geometry[group][old])
                        for field in ("bounds","labelBounds"):
                            if field in part:
                                part[field]["x"]+=dx
                                part[field]["y"]+=dy
                        for segment in part.get("separatorSegments",()):
                            for point in segment:
                                point["x"]+=dx; point["y"]+=dy
                        geometry[group][new]=part
            for key,duplicate in copies:
                # Transitions are reconstructed from the original edges below.
                pending=list(duplicate.get("regions",()))
                while pending:
                    region=pending.pop()
                    region["transitions"]=[]
                    pending.extend(child for v in region["vertices"] for child in v.get("regions",()))
                owner=elements[operation["regionId"]] if kind=="paste" else owners[key]
                owner["vertices"].append(duplicate)
                created.append(duplicate["id"])
            for key,edge in edges.items():
                if edge["sourceId"] in remap and edge["targetId"] in remap:
                    copy=deepcopy(edge)
                    copy["id"]=fresh_id(allocated,"transition")
                    copy["sourceId"],copy["targetId"]=remap[edge["sourceId"]],remap[edge["targetId"]]
                    containing_owner(model,copy["sourceId"],copy["targetId"])["transitions"].append(copy)
                    affected.add(copy["id"])
                    raw=operation.get("provenance",provenance)
                    validate_provenance(raw)
                    if key in raw:
                        provenance[copy["id"]]=deepcopy(raw[key])
            changed.update(remap.values())
        else:
            raise InputError(f"Unsupported editor operation {kind!r}.")

    model,warnings=prepare_model(model,input_format="smd",max_vertices=max_vertices,max_edges=max_edges)
    vertices,ancestors,regions,edges=model_index(model)
    # Retain positions for every surviving State. New JSON elements receive
    # placement inside their declared Region before routing and validation.
    elements,owners,_=index_model(model)
    missing=set(vertices)-set(geometry["nodes"])
    placement=_Placement(model,options)
    for region in model["regions"]:
        if region["id"] not in geometry["regions"]:
            view=geometry["viewport"]
            geometry["regions"][region["id"]]={"bounds":box(view["x"]+view["width"]+24,view["y"],200,200)}
    for key in vertices:
        if key not in missing:
            continue
        owner=owners[key]["id"]
        if owner not in geometry["regions"]:
            raise InputError("Place a new nested Composite using the component palette first.")
        rb=geometry["regions"][owner]["bounds"]
        w,h=placement.size_vertex(key)
        x,y=rb["x"]+24,rb["y"]+24
        for _ in range(500):
            proposed=box(x,y,w,h)
            siblings=[geometry["nodes"][v["id"]]["bounds"] for v in owners[key]["vertices"]
                      if v["id"] in geometry["nodes"]]
            if not any(overlap(proposed,b) for b in siblings):
                break
            y+=h+24
        placement.place_vertex(key,x,y,w,h)
        # A new Composite's descendants are placed together. Existing IDs retain
        # their manual geometry, including when JSON inserts a new sibling.
        for identifier,part in placement.nodes.items():
            geometry["nodes"].setdefault(identifier,part)
        for identifier,part in placement.regions.items():
            geometry["regions"].setdefault(identifier,part)
        changed.add(key)
    geometry["nodes"]={k:v for k,v in geometry["nodes"].items() if k in vertices}
    geometry["regions"]={k:v for k,v in geometry["regions"].items() if k in regions}
    geometry["edges"]={k:v for k,v in geometry["edges"].items() if k in edges}
    for key,vertex in vertices.items():
        if vertex["kind"] in ("state","composite"):
            fit_text(vertex,geometry["nodes"][key])
        if geometry["nodes"][key]!=source_layout["nodes"].get(key):
            changed.add(key)
    for key,edge in edges.items():
        old=source_elements.get(key,{})
        if any(edge.get(field)!=old.get(field) for field in ("triggers","guard","effect")) and edge.get("sourceText")==old.get("sourceText"):
            if "sourceText" in edge:
                provenance.setdefault(key,{field:edge[field] for field in ("sourceText","sourceInteractionId") if field in edge})
                edge.pop("sourceText")
        if (key not in geometry["edges"] or edge!=source_elements.get(key)
                or edge["sourceId"] in changed or edge["targetId"] in changed):
            affected.add(key)
        elif key in geometry["edges"]:
            legal={edge["sourceId"],edge["targetId"],*ancestors[edge["sourceId"]],*ancestors[edge["targetId"]]}
            obstacles=[geometry["nodes"][identifier]["bounds"] for identifier in changed
                       if identifier in vertices and identifier not in legal]
            path=geometry["edges"][key]
            if any(hits_box(a,b,rect(bounds)) for a,b in _Placement._segments(path["points"]) for bounds in obstacles):
                affected.add(key)
            elif path.get("labelBounds") and any(overlap(path["labelBounds"],bounds) for bounds in obstacles):
                affected.add(key)
    # Expand top-level editing space, without changing region membership.
    for region in model["regions"]:
        b=geometry["regions"][region["id"]]["bounds"]
        spans=[geometry["nodes"][v["id"]]["bounds"] for v in region["vertices"]]
        if spans:
            x=min(b["x"],min(p["x"] for p in spans)-24)
            y=min(b["y"],min(p["y"] for p in spans)-24)
            r=max(b["x"]+b["width"],max(p["x"]+p["width"] for p in spans)+24)
            bottom=max(b["y"]+b["height"],max(p["y"]+p["height"] for p in spans)+24)
            b.update(x=x,y=y,width=r-x,height=bottom-y)
    budget=SearchBudget(500_000,timeout)
    if affected:
        _link_paths(model,geometry,affected,options,budget)
    geometry["edges"].update(manual_edges)
    _reframe(geometry)
    quality=validate_scene(model,geometry,timeout=timeout)
    validate_locks(geometry,locked)
    if manual_edges and (quality["label_collisions"] or quality["label_path_intersections"]):
        raise InputError("Manual paths or labels intersect another label.")
    return {"model":model,"layout":geometry,"quality":quality,"svg":render(model,geometry),
            "diagnostics":[asdict(w) for w in warnings],"provenance":provenance,"created":created,
            "edit":{"affected":len(affected),"changed":sorted(changed),"fullLayout":False}}
