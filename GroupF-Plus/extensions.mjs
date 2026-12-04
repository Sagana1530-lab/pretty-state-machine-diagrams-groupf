import { paToSmd } from "./pa-adapter.mjs";
import { inspectPA } from "./task1e/syntax.mjs";
import { hierarchicalSource, hierarchicalMetadata } from "./task1e/extended-example.mjs";

const paSource = el("pa-extension-source");
const paMetadata = el("pa-extension-metadata");
const paStatus = el("pa-extension-status");
const paTree = el("pa-extension-tree");
const paGenerate = el("pa-extension-generate");

function loadPAExample() {
  paSource.value = hierarchicalSource;
  paMetadata.value = JSON.stringify(hierarchicalMetadata, null, 2);
  paTree.hidden = true;
  paStatus.textContent = "";
}

el("pa-extension-example").addEventListener("click", loadPAExample);
el("pa-extension-ast").addEventListener("click", () => {
  paTree.hidden = true;
  try {
    const ast = inspectPA(paSource.value, { opaqueConditions: true });
    el("pa-extension-output").textContent = JSON.stringify(ast, null, 2);
    paTree.hidden = false;
    paTree.open = true;
    paStatus.textContent = "語法檢查完成。";
  } catch (error) {
    paStatus.textContent = error.message;
  }
});
paGenerate.addEventListener("click", async () => {
  if (busy || jsonDraft) {
    paStatus.textContent = busy ? "請等候目前的排版完成。" : "請先套用或放棄 JSON 草稿。";
    return;
  }
  paGenerate.disabled = true;
  try {
    const rawSource = paSource.value;
    const metadata = JSON.parse(paMetadata.value);
    const { model } = paToSmd(rawSource, metadata);
    paStatus.textContent = "已轉換成 SMD，正在交由 Group F 排版。";
    const ok = await generate("generate", { input: {
      source: JSON.stringify(model),
      format: "smd",
      originalSource: JSON.stringify({ processAlgebra: rawSource, metadata }, null, 2),
    } });
    paStatus.textContent = ok
      ? "已依暫定規則產生圖形，可在 Group F 畫布上編輯。"
      : "未完成排版，請查看生成狀態與診斷。";
  } catch (error) {
    paStatus.textContent = error.message;
  } finally {
    paGenerate.disabled = false;
  }
});
loadPAExample();

const dialog = el("fixed-dialog");
const fixedSource = el("fixed-source");
const fixedPreview = el("fixed-preview");
const fixedStatus = el("fixed-status");
const fixedDownload = el("fixed-download");

let fixedOffset = { x: 0, y: 0 };
let fixedPan = null;

function updateFixedView() {
  const svg = fixedPreview.querySelector("svg");
  if (svg) svg.style.translate = `${fixedOffset.x}px ${fixedOffset.y}px`;
}

function resetFixedView() {
  fixedOffset = { x: 0, y: 0 };
  updateFixedView();
}

fixedPreview.addEventListener("pointerdown", event => {
  if (!event.isPrimary || event.button !== 0 || !fixedPreview.querySelector("svg")) return;
  event.preventDefault();
  fixedPan = {
    id: event.pointerId,
    x: event.clientX - fixedOffset.x,
    y: event.clientY - fixedOffset.y,
  };
  fixedPreview.setPointerCapture(event.pointerId);
  fixedPreview.classList.add("is-dragging");
});
fixedPreview.addEventListener("pointermove", event => {
  if (fixedPan?.id !== event.pointerId) return;
  fixedOffset = { x: event.clientX - fixedPan.x, y: event.clientY - fixedPan.y };
  updateFixedView();
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  fixedPreview.addEventListener(type, event => {
    if (fixedPan?.id !== event.pointerId) return;
    fixedPan = null;
    fixedPreview.classList.remove("is-dragging");
  });
}
el("fixed-reset-view").addEventListener("click", resetFixedView);

function renderFixed() {
  fixedPreview.replaceChildren();
  fixedDownload.disabled = true;
  try {
    const model = JSON.parse(fixedSource.value);
    window.SMDRenderer.render(model, fixedPreview);
    resetFixedView();
    fixedDownload.disabled = false;
    fixedStatus.textContent = "已使用輸入提供的座標繪製圖形。";
  } catch (error) {
    fixedStatus.textContent = error.message;
  }
}

async function loadFixedExample() {
  const button = el("fixed-example");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch("./examples/special-elements.json");
    if (!response.ok) throw new Error("無法載入繪圖範例。");
    fixedSource.value = await response.text();
    renderFixed();
  } catch (error) {
    fixedStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

el("open-fixed").addEventListener("click", () => {
  dialog.showModal();
  if (!fixedSource.value) void loadFixedExample();
});
el("close-fixed").addEventListener("click", () => dialog.close());
el("fixed-example").addEventListener("click", loadFixedExample);
el("fixed-render").addEventListener("click", renderFixed);
el("fixed-file").addEventListener("change", async event => {
  const field = event.target;
  const file = field.files[0];
  if (!file) return;
  try {
    if (file.size > 512 * 1024) throw new Error("檔案超過 512 KiB。");
    fixedSource.value = await file.text();
    renderFixed();
  } catch (error) {
    fixedStatus.textContent = error.message;
  } finally {
    field.value = "";
  }
});
fixedSource.addEventListener("input", () => {
  fixedDownload.disabled = true;
  fixedStatus.textContent = "輸入已有變更。按「繪製圖形」更新預覽。";
});
fixedDownload.addEventListener("click", () => {
  const svg = fixedPreview.querySelector("svg").cloneNode(true);
  svg.style.removeProperty("translate");
  const xml = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "fixed-state-machine.svg";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
