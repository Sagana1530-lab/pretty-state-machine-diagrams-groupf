import { buildPreviewModel } from "./task1e/hierarchical.mjs";

const pseudostates = new Map([
  ["initial", "initial"], ["choice", "choice"], ["junction", "junction"],
  ["shallowH", "shallowHistory"], ["deepH", "deepHistory"], ["terminate", "terminate"],
  ["fork", "fork"], ["join", "join"], ["entryP", "entryPoint"], ["exitP", "exitPoint"],
]);

function copyName(source, target) {
  if (source.name === undefined) return;
  if (typeof source.name !== "string" || !source.name.trim()) {
    throw new Error(`Task1F 要求明確名稱包含可見文字（${source.id}）。`);
  }
  target.displayName = source.name;
}

function convertBehaviors(lines = [], id) {
  const behaviors = {};
  for (const line of lines) {
    const action = /^(entry|exit|do) \/ ([\s\S]+)$/.exec(line);
    if (action) {
      (behaviors[action[1]] ??= []).push(action[2]);
    } else if (line.endsWith(" / defer") && line.length > 8) {
      (behaviors.defer ??= []).push(line.slice(0, -8));
    } else if (line.startsWith("{") && line.endsWith("}") && line.length > 2) {
      if ("invariant" in behaviors) throw new Error(`Task1F 每個狀態限一個 invariant（${id}）。`);
      behaviors.invariant = line.slice(1, -1);
    } else {
      throw new Error(`無法轉換狀態行為（${id}）。`);
    }
  }
  return behaviors;
}

export function paToSmd(source, metadata) {
  if (metadata?.layout !== undefined) {
    throw new Error("這個入口會由 Task1F 排版。請移除 Task1E 的 layout 欄位，或使用 Task1E 原版呈現指定座標。");
  }
  const { model, diagnostics } = buildPreviewModel(source, metadata);
  const root = { id: "pa-root", vertices: [], transitions: [] };
  const regions = new Map(model.regions.map(region => {
    const converted = { id: region.id, vertices: [], transitions: [] };
    copyName(region, converted);
    return [region.id, converted];
  }));
  const regionsByOwner = new Map();
  for (const region of model.regions) {
    if (!regionsByOwner.has(region.parent)) regionsByOwner.set(region.parent, []);
    regionsByOwner.get(region.parent).push(regions.get(region.id));
  }

  const owners = new Map();
  for (const vertex of model.vertices) {
    const { id, kind } = vertex;
    if (kind === "submachine") {
      throw new Error(`Task1F 的 SMD 格式未定義 submachine state（${id}）。請使用 Task1E 原版。`);
    }
    const converted = { id, kind: kind === "simple" ? "state" : kind };
    if (pseudostates.has(kind)) {
      converted.kind = "pseudostate";
      converted.pseudostateKind = pseudostates.get(kind);
    }
    copyName(vertex, converted);
    if (kind === "composite") converted.regions = regionsByOwner.get(id);
    const behaviors = convertBehaviors(vertex.behaviors, id);
    if (Object.keys(behaviors).length) converted.behaviors = behaviors;
    const owner = vertex.region === undefined ? root : regions.get(vertex.region);
    owner.vertices.push(converted);
    owners.set(id, owner);
  }

  for (const { id, source, target, label } of model.transitions) {
    const owner = owners.get(source);
    if (owner !== owners.get(target)) {
      throw new Error(`PA 預覽轉接目前限同一區域的轉移（${id}）。`);
    }
    const edge = { id, sourceId: source, targetId: target };
    if (label.trigger) edge.triggers = [label.trigger];
    if (label.guard) edge.guard = label.guard;
    if (label.effect) edge.effect = label.effect;
    owner.transitions.push(edge);
  }

  return { model: { schemaVersion: "0.1.0-draft", id: "pa-preview", regions: [root] }, diagnostics };
}
