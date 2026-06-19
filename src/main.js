const svgNS = "http://www.w3.org/2000/svg";
const STORAGE_KEY = "beiweng-layout-editor:v1";
const PROJECT_VERSION = 3;
const CANVAS_WIDTH = 900;
const BASE_HEIGHT = 1320;
const CENTER_X = 450;
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.15;
const canvas = document.getElementById("canvas");
const ARROW_DIRECTIONS = {
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
};

const state = {
  selectedId: null,
  drag: null,
  pan: null,
  activeGroupSide: "right",
  canvasWidth: CANVAS_WIDTH,
  layoutHeight: BASE_HEIGHT,
  blocks: [],
  mainBlocks: makeDefaultMainBlocks(),
  groupRows: makeDefaultGroupRows(),
  viewport: { zoom: 1, scrollLeft: null, scrollTop: null, restored: false },
};

const els = {
  mainBlocks: document.getElementById("mainBlocks"),
  addMainBlock: document.getElementById("addMainBlock"),
  mainSize: document.getElementById("mainSize"),
  smallSize: document.getElementById("smallSize"),
  groups: document.getElementById("groups"),
  groupTabs: document.getElementById("groupTabs"),
  canvasWrap: document.querySelector(".canvas-wrap"),
  canvasFrame: document.querySelector(".canvas-frame"),
  selectionHint: document.getElementById("selectionHint"),
  zoomValue: document.getElementById("zoomValue"),
  undoMove: document.getElementById("undoMove"),
  projectFile: document.getElementById("projectFile"),
};

let saveTimer = null;
let toastTimer = null;
let lastToastAt = 0;
let pendingDelete = null;
let pendingDeleteTimer = null;
let keyHold = { key: "", startedAt: 0 };
let keyMoveSnapshot = null;
let isRestoringScroll = false;
let undoStack = [];

function makeId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function makeDefaultMainBlocks() {
  return [
    { id: makeId("main-block"), text: "尊" },
    { id: makeId("main-block"), text: "慈母罗氏\n严父朱村长" },
    { id: makeId("main-block"), text: "老" },
    { id: makeId("main-block"), text: "安\n大" },
    { id: makeId("main-block"), text: "人" },
  ];
}

function makeDefaultGroupRows() {
  return {
    left: [
      {
        id: makeId("row"),
        groups: [
          {
            id: makeId("group"),
            blocks: [
              { id: makeId("block"), label: "孝男", names: "姓名一、姓名二" },
            ],
          },
        ],
      },
      {
        id: makeId("row"),
        groups: [
          {
            id: makeId("group"),
            blocks: [
              { id: makeId("block"), label: "孝女", names: "姓名一、姓名二" },
            ],
          },
        ],
      },
    ],
    right: [
      {
        id: makeId("row"),
        groups: [
          {
            id: makeId("group"),
            blocks: [
              { id: makeId("block"), label: "外甥女", names: "AXX、BXX" },
              { id: makeId("block"), label: "外甥婿", names: "CXX、DXX" },
            ],
          },
          {
            id: makeId("group"),
            blocks: [
              { id: makeId("block"), label: "曾孙", names: "AXX、BXX" },
              { id: makeId("block"), label: "曾孙女", names: "CXX、DXX" },
            ],
          },
        ],
      },
    ],
  };
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveProject, 250);
}

function showSaveToast(message = "已自动保存") {
  const now = Date.now();
  if (message === "已自动保存" && now - lastToastAt < 500) return;
  lastToastAt = now;

  let toast = document.querySelector(".save-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.className = "save-toast";
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
  }, 1400);
}

function updateSelectionHint() {
  if (!els.selectionHint) return;
  const hasSelection = Boolean(
    state.selectedId &&
      state.blocks.some((block) => block.id === state.selectedId)
  );
  els.selectionHint.hidden = !hasSelection;
}

function clearSelection() {
  if (!state.selectedId) return;
  state.selectedId = null;
  renderCanvas();
  updateSelectionHint();
}

function updateUndoButton() {
  if (!els.undoMove) return;
  const disabled = undoStack.length === 0;
  els.undoMove.disabled = disabled;
  els.undoMove.hidden = disabled;
}

function makeMoveSnapshot(block) {
  return block
    ? {
        id: block.id,
        x: block.x,
        y: block.y,
        manual: Boolean(block.manual),
      }
    : null;
}

function pushMoveUndo(before, after) {
  if (!before || !after) return;
  if (
    before.id !== after.id ||
    (before.x === after.x &&
      before.y === after.y &&
      before.manual === after.manual)
  )
    return;
  undoStack.push({ before, after });
  if (undoStack.length > 10) undoStack = undoStack.slice(-10);
  updateUndoButton();
}

function undoLastMove() {
  const entry = undoStack.pop();
  if (!entry) {
    updateUndoButton();
    return;
  }
  const block = state.blocks.find((item) => item.id === entry.before.id);
  if (!block || block.locked) {
    updateUndoButton();
    return;
  }
  block.x = entry.before.x;
  block.y = entry.before.y;
  block.manual = entry.before.manual;
  state.selectedId = block.id;
  renderCanvas();
  updateSelectionHint();
  updateUndoButton();
  saveProject("已撤销移动");
}

function clearUndoStack() {
  undoStack = [];
  keyMoveSnapshot = null;
  updateUndoButton();
}

function isTypingTarget(target) {
  return Boolean(
    target?.closest?.("input, textarea, select, [contenteditable='true']")
  );
}

function getNudgeStep(event) {
  const now = performance.now();
  if (keyHold.key !== event.key || !event.repeat) {
    keyHold = { key: event.key, startedAt: now };
    return 1;
  }

  const heldFor = now - keyHold.startedAt;
  if (heldFor > 1500) return 10;
  if (heldFor > 600) return 5;
  return 1;
}

function nudgeSelectedBlock(event) {
  const direction = ARROW_DIRECTIONS[event.key];
  if (!direction || isTypingTarget(event.target)) return;

  const block = state.blocks.find((item) => item.id === state.selectedId);
  if (!block || block.locked) return;

  event.preventDefault();
  if (!keyMoveSnapshot || keyMoveSnapshot.id !== block.id) {
    keyMoveSnapshot = makeMoveSnapshot(block);
  }
  const step = getNudgeStep(event);
  block.x += direction.dx * step;
  block.y += direction.dy * step;
  block.manual = true;
  renderCanvas();
  updateSelectionHint();
  scheduleSave();
}

function splitNames(value) {
  return String(value || "")
    .split(/[、,，\n\s]+/)
    .map((name) => name.trim())
    .filter(Boolean);
}

function hasGenerationBlockData(block) {
  return Boolean(
    String(block?.label || "").trim() || String(block?.names || "").trim()
  );
}

function hasGenerationGroupData(group) {
  return Boolean(group?.blocks?.some(hasGenerationBlockData));
}

function hasGenerationRowData(row) {
  return Boolean(row?.groups?.some(hasGenerationGroupData));
}

function hasMainBlockData(block) {
  return Boolean(String(block?.text || "").trim());
}

function resetPendingDelete() {
  if (pendingDelete?.button?.isConnected) {
    pendingDelete.button.textContent = pendingDelete.label;
    pendingDelete.button.classList.remove("confirm-delete");
  }
  pendingDelete = null;
  clearTimeout(pendingDeleteTimer);
}

function requestDeleteConfirmation(key, button, hasData, options = {}) {
  if (!hasData) return true;
  if (pendingDelete?.key === key) {
    resetPendingDelete();
    return true;
  }

  resetPendingDelete();
  pendingDelete = { key, button, label: button.textContent };
  button.textContent = options.confirmLabel || "确认删除";
  button.classList.add("confirm-delete");
  showSaveToast(options.message || "再次点击确认删除");
  pendingDeleteTimer = setTimeout(resetPendingDelete, 2500);
  return false;
}

function splitMainColumns(value) {
  return String(value || "")
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ""))
    .filter(Boolean);
}

function longestCommonPrefix(values) {
  const labels = values
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  if (!labels.length) return "";
  let prefix = labels[0];
  labels.slice(1).forEach((label) => {
    while (prefix && !label.startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
    }
  });
  return prefix;
}

function buildNameParts(names) {
  const prefix = names.length > 1 ? longestCommonPrefix(names) : "";
  const suffixes = prefix
    ? names.map((name) => name.slice(prefix.length))
    : names;
  return { prefix, suffixes };
}

function buildNameClusters(names) {
  let remaining = [...names];
  const clusters = [];
  while (remaining.length) {
    const seed = remaining[0];
    let bestPrefix = "";
    remaining.slice(1).forEach((name) => {
      const prefix = longestCommonPrefix([seed, name]);
      if ([...prefix].length > [...bestPrefix].length) bestPrefix = prefix;
    });

    if (!bestPrefix) {
      clusters.push({ prefix: "", suffixes: [seed] });
      remaining = remaining.slice(1);
      continue;
    }

    const grouped = remaining.filter((name) => name.startsWith(bestPrefix));
    remaining = remaining.filter((name) => !name.startsWith(bestPrefix));
    clusters.push(buildNameParts(grouped));
  }
  return clusters;
}

function reverseText(value) {
  return [...String(value || "")].reverse().join("");
}

function getCenteredColumnX(index, total, centerX, gap) {
  return centerX + (index - (total - 1) / 2) * gap;
}

function getMainBodySize(mainSize) {
  return Math.max(34, Math.round(mainSize * 0.82));
}

function getMainBodyColumnGap(mainSize, bodySize = getMainBodySize(mainSize)) {
  return Math.max(112, Math.round(bodySize * 1.7), Math.round(mainSize * 1.45));
}

function getMainBlockGap(mainSize) {
  return Math.max(32, Math.round(mainSize * 0.45));
}

function getMainBlockSize(index, mainSize) {
  return index === 0 ? mainSize : getMainBodySize(mainSize);
}

function getMainBlockCharGap(index) {
  return index === 0 ? 12 : 9;
}

function getMainBlockColumnGap(
  index,
  mainSize,
  size = getMainBlockSize(index, mainSize)
) {
  if (index === 0) return Math.max(96, Math.round(size * 1.45));
  return getMainBodyColumnGap(mainSize, size);
}

function getGenerationFontSize() {
  const value = Number(els.smallSize.value);
  if (!Number.isFinite(value)) return 26;
  return Math.min(52, Math.max(14, value));
}

function getMainBodyStartY(head) {
  if (!head?.text) return 360;
  const headHeight = [...head.text].length * (head.size + head.gap) + 12;
  return Math.max(
    360,
    Math.round(head.y + headHeight + Math.max(32, head.size * 0.45))
  );
}

function cloneRows(rows) {
  return {
    left: normalizeRows(rows?.left || []),
    right: normalizeRows(rows?.right || []),
  };
}

function normalizeRows(rows) {
  return rows.map((row) => ({
    id: row.id || makeId("row"),
    groups: Array.isArray(row.groups)
      ? row.groups.map((group) => ({
          id: group.id || makeId("group"),
          blocks: Array.isArray(group.blocks)
            ? group.blocks.map((block) => ({
                id: block.id || makeId("block"),
                label: block.label || "",
                names: block.names || "",
              }))
            : [],
        }))
      : [],
  }));
}

function normalizeMainBlocks(blocks) {
  const source = Array.isArray(blocks) ? blocks : [];
  const normalized = source.map((block) => ({
    id: block.id || makeId("main-block"),
    text: block.text || "",
  }));
  while (normalized.length < 2) {
    normalized.push({ id: makeId("main-block"), text: "" });
  }
  return normalized;
}

function cloneMainBlocks(blocks = state.mainBlocks) {
  return normalizeMainBlocks(blocks).map((block) => ({
    id: block.id,
    text: block.text,
  }));
}

function makeBlock(partial) {
  return {
    id: partial.id || crypto.randomUUID(),
    text: partial.text || "",
    x: partial.x || CENTER_X,
    y: partial.y || 120,
    size: partial.size || 32,
    gap: partial.gap ?? 4,
    weight: partial.weight || 500,
    color: partial.color || "#f5d45f",
    orientation: partial.orientation || "vertical",
    role: partial.role || "text",
    side: partial.side || "center",
    rowId: partial.rowId || "",
    groupId: partial.groupId || "",
    mainIndex: Number.isFinite(partial.mainIndex) ? partial.mainIndex : 0,
    groupData: partial.groupData
      ? cloneGenerationGroup(partial.groupData)
      : null,
    manual: Boolean(partial.manual),
    locked: Boolean(partial.locked),
  };
}

function cloneGenerationGroup(group) {
  return {
    id: group.id || makeId("group"),
    blocks: Array.isArray(group.blocks)
      ? group.blocks.map((block) => ({
          id: block.id || makeId("block"),
          label: block.label || "",
          names: block.names || "",
        }))
      : [],
  };
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      }[char])
  );
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

function renderMainBlocksEditor() {
  if (!els.mainBlocks) return;
  els.mainBlocks.innerHTML = "";
  state.mainBlocks = normalizeMainBlocks(state.mainBlocks);
  state.mainBlocks.forEach((block, index) => {
    const blockNode = document.createElement("section");
    blockNode.className = "main-block-editor";
    blockNode.dataset.mainBlockId = block.id;
    blockNode.innerHTML = `
      <header>
        <span>中榜块 ${index + 1}</span>
        <span class="row-actions">
          <button class="compact-button" type="button" data-main-action="move-up" data-main-block-id="${
            block.id
          }" ${index === 0 ? "disabled" : ""}>上移</button>
          <button class="compact-button" type="button" data-main-action="move-down" data-main-block-id="${
            block.id
          }" ${
      index === state.mainBlocks.length - 1 ? "disabled" : ""
    }>下移</button>
          <button class="compact-button danger" type="button" data-main-action="remove" data-main-block-id="${
            block.id
          }" ${state.mainBlocks.length <= 2 ? "disabled" : ""}>删除</button>
        </span>
      </header>
      <textarea data-main-field="text" data-main-block-id="${
        block.id
      }">${escapeHtml(block.text)}</textarea>
    `;
    els.mainBlocks.appendChild(blockNode);
  });
}

function renderGroupsEditor() {
  els.groupTabs.querySelectorAll("[data-side]").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.side === state.activeGroupSide
    );
  });

  const rows = state.groupRows[state.activeGroupSide];
  els.groups.innerHTML = "";
  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "当前侧还没有行。点击右上角“新增行”开始录入。";
    els.groups.appendChild(empty);
    return;
  }

  rows.forEach((row, rowIndex) => {
    const rowNode = document.createElement("section");
    rowNode.className = "generation-row";
    rowNode.dataset.rowId = row.id;
    rowNode.innerHTML = `
      <header>
        <span>第 ${rowIndex + 1} 行</span>
        <span class="row-actions">
          <button class="compact-button" type="button" data-action="add-group" data-row-id="${
            row.id
          }">新增分组</button>
          <button class="compact-button danger" type="button" data-action="remove-row" data-row-id="${
            row.id
          }">删除</button>
        </span>
      </header>
    `;

    row.groups.forEach((group, groupIndex) => {
      const groupNode = document.createElement("div");
      groupNode.className = "generation-group-editor";
      groupNode.dataset.groupId = group.id;
      groupNode.innerHTML = `
        <header>
          <span>辈分分组 ${groupIndex + 1}</span>
          <span class="row-actions">
            <button class="compact-button" type="button" data-action="add-block" data-row-id="${
              row.id
            }" data-group-id="${group.id}">新增块</button>
            <button class="compact-button danger" type="button" data-action="remove-group" data-row-id="${
              row.id
            }" data-group-id="${group.id}">删除</button>
          </span>
        </header>
      `;

      group.blocks.forEach((block, blockIndex) => {
        const blockNode = document.createElement("div");
        blockNode.className = "generation-block-editor";
        blockNode.innerHTML = `
          <div class="generation-block-title">
            <label class="inline-field">辈分
              <input data-field="label" data-row-id="${
                row.id
              }" data-group-id="${group.id}" data-block-id="${
          block.id
        }" value="${escapeAttr(block.label)}" />
            </label>
            <button class="compact-button danger" type="button" data-action="remove-block" data-row-id="${
              row.id
            }" data-group-id="${group.id}" data-block-id="${
          block.id
        }">删除</button>
          </div>
          <label class="generation-block-names inline-field">姓名
            <input data-field="names" data-row-id="${row.id}" data-group-id="${
          group.id
        }" data-block-id="${block.id}" value="${escapeAttr(block.names)}" />
          </label>
        `;
        groupNode.appendChild(blockNode);
      });

      rowNode.appendChild(groupNode);
    });

    els.groups.appendChild(rowNode);
  });
}

function collectFormData() {
  return {
    mainSize: els.mainSize.value,
    smallSize: els.smallSize.value,
  };
}

function applyFormData(form) {
  if (!form) return;
  els.mainSize.value = form.mainSize ?? els.mainSize.value;
  els.smallSize.value = form.smallSize ?? els.smallSize.value;
}

function makeProjectPayload() {
  readMainBlocksFromEditor();
  readGroupRowsFromEditor();
  captureViewportScroll();
  return {
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    form: collectFormData(),
    mainBlocks: cloneMainBlocks(),
    activeGroupSide: state.activeGroupSide,
    groupRows: cloneRows(state.groupRows),
    blocks: state.blocks.map((block) => ({
      ...block,
      groupData: block.groupData ? cloneGenerationGroup(block.groupData) : null,
    })),
    viewport: {
      zoom: state.viewport.zoom,
      scrollLeft: state.viewport.scrollLeft,
      scrollTop: state.viewport.scrollTop,
    },
  };
}

function applyProjectPayload(payload) {
  if (!payload) throw new Error("不支持的工程文件格式");
  applyFormData(payload.form);
  state.activeGroupSide = payload.activeGroupSide === "left" ? "left" : "right";

  const removedRoles = new Set([
    "title",
    "date",
    "group",
    "heir",
    "main-head",
    "main-body",
    "main-block",
  ]);
  const removedIds = new Set([
    "top-title",
    "left-date",
    "right-birth",
    "right-death",
  ]);
  state.blocks = Array.isArray(payload.blocks)
    ? payload.blocks
        .filter(
          (block) =>
            !removedRoles.has(block.role) &&
            !removedIds.has(block.id) &&
            block.id !== "main"
        )
        .map((block) => makeBlock(block))
    : [];

  if (payload.version === PROJECT_VERSION) {
    state.mainBlocks = normalizeMainBlocks(payload.mainBlocks);
    state.groupRows = cloneRows(payload.groupRows);
  } else if (payload.version === 2) {
    state.mainBlocks = normalizeMainBlocks([
      { id: makeId("main-block"), text: payload.form?.honorText || "故显妣" },
      {
        id: makeId("main-block"),
        text: payload.form?.mainText || "唐母\n良婆\n之墓",
      },
    ]);
    state.groupRows = cloneRows(payload.groupRows);
  } else if (payload.version === 1) {
    state.mainBlocks = normalizeMainBlocks([
      { id: makeId("main-block"), text: payload.form?.honorText || "故显妣" },
      {
        id: makeId("main-block"),
        text: payload.form?.mainText || "唐母\n良婆\n之墓",
      },
    ]);
    state.groupRows = { left: [], right: [] };
  } else {
    throw new Error("不支持的工程文件格式");
  }

  state.selectedId = null;
  state.drag = null;
  state.pan = null;
  clearUndoStack();
  state.viewport = {
    zoom: Number.isFinite(payload.viewport?.zoom) ? payload.viewport.zoom : 1,
    scrollLeft: Number.isFinite(payload.viewport?.scrollLeft)
      ? payload.viewport.scrollLeft
      : null,
    scrollTop: Number.isFinite(payload.viewport?.scrollTop)
      ? payload.viewport.scrollTop
      : null,
    restored: false,
  };
  renderMainBlocksEditor();
  renderGroupsEditor();
  syncFormToBlocks({ save: false });
}

function saveProject(message) {
  clearTimeout(saveTimer);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(makeProjectPayload()));
  showSaveToast(message);
}

function restoreProject() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return false;
  try {
    const payload = JSON.parse(raw);
    applyProjectPayload(payload);
    if (payload.version !== PROJECT_VERSION) {
      clearTimeout(saveTimer);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(makeProjectPayload()));
    }
    return true;
  } catch (error) {
    console.warn("自动保存恢复失败", error);
    return false;
  }
}

function exportProjectJson() {
  const payload = makeProjectPayload();
  download(
    new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    "碑文排版工程.json"
  );
}

function importProjectJson(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const payload = JSON.parse(String(reader.result));
      applyProjectPayload(payload);
      saveProject();
    } catch (error) {
      alert(`导入失败：${error.message}`);
    } finally {
      els.projectFile.value = "";
    }
  };
  reader.readAsText(file);
}

function readGroupRowsFromEditor() {
  const side = state.activeGroupSide;
  const nextRows = cloneRows(state.groupRows);
  els.groups.querySelectorAll("[data-field]").forEach((input) => {
    const row = nextRows[side].find((item) => item.id === input.dataset.rowId);
    const group = row?.groups.find((item) => item.id === input.dataset.groupId);
    const block = group?.blocks.find(
      (item) => item.id === input.dataset.blockId
    );
    if (block) block[input.dataset.field] = input.value;
  });
  state.groupRows = nextRows;
}

function readMainBlocksFromEditor() {
  if (!els.mainBlocks) return;
  const nextBlocks = cloneMainBlocks();
  els.mainBlocks.querySelectorAll("[data-main-field]").forEach((input) => {
    const block = nextBlocks.find(
      (item) => item.id === input.dataset.mainBlockId
    );
    if (block) block[input.dataset.mainField] = input.value;
  });
  state.mainBlocks = normalizeMainBlocks(nextBlocks);
}

function getBlockOrder(block, prefix) {
  const match = String(block.id).match(new RegExp(`^${prefix}-(\\d+)$`));
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function buildMainBlockLayout(block) {
  const mainSize = Number(els.mainSize.value) || 74;
  const index = block.mainIndex || 0;
  const columns = splitMainColumns(block.text);
  const visibleColumns = columns.length ? columns : [""];
  const size = getMainBlockSize(index, mainSize);
  const gap = getMainBlockCharGap(index);
  const lineStep = size + gap;
  const columnGap = getMainBlockColumnGap(index, mainSize, size);
  const maxLength = Math.max(
    1,
    ...visibleColumns.map((text) => [...text].length)
  );
  const width = Math.max(size, (visibleColumns.length - 1) * columnGap + size);
  const height = maxLength * lineStep + 12;
  return {
    columns,
    visibleColumns,
    size,
    gap,
    lineStep,
    columnGap,
    width,
    height,
    x: -width / 2,
    y: -8,
  };
}

function makeMainBlock(item, index, y, mainSize) {
  const size = getMainBlockSize(index, mainSize);
  return makeBlock({
    id: `main-block-${index}`,
    text: item.text,
    x: CENTER_X,
    y,
    size,
    gap: getMainBlockCharGap(index),
    weight: 800,
    role: "main-block",
    side: "center",
    locked: true,
    mainIndex: index,
  });
}

function syncMainFieldsToBlocks() {
  readMainBlocksFromEditor();
  const mainSize = Number(els.mainSize.value) || 74;
  let y = 230;
  const nextMainBlocks = state.mainBlocks.map((item, index) => {
    const block = makeMainBlock(item, index, y, mainSize);
    const layout = buildMainBlockLayout(block);
    y += layout.height + getMainBlockGap(mainSize);
    return block;
  });

  state.blocks = state.blocks
    .filter(
      (block) =>
        block.role !== "main-head" &&
        block.role !== "main-body" &&
        block.role !== "main-block"
    )
    .concat(nextMainBlocks);
}

function syncGroupRowsToBlocks() {
  readGroupRowsFromEditor();
  const smallSize = getGenerationFontSize();
  const existingBlocks = state.blocks.slice();
  const nextBlocks = [];
  const defaultBaseY = getGenerationBaseY();
  const rowYMaps = {
    left: getGenerationRowYMap("left", defaultBaseY, smallSize),
    right: getGenerationRowYMap("right", defaultBaseY, smallSize),
  };

  ["left", "right"].forEach((side) => {
    const rows = state.groupRows[side] || [];
    rows.forEach((row) => {
      row.groups.forEach((group, groupIndex) => {
        const id = `${side}-${group.id}`;
        const defaultY = rowYMaps[side].get(row.id) ?? defaultBaseY;
        const existing = existingBlocks.find((block) => block.id === id);
        const block =
          existing ||
          makeBlock({
            id,
            x: getDefaultGenerationX(side, groupIndex),
            y: defaultY,
            size: smallSize,
            gap: 3,
            weight: 700,
            role: "generation-group",
            side,
            rowId: row.id,
            groupId: group.id,
          });
        block.size = smallSize;
        block.role = "generation-group";
        block.side = side;
        block.rowId = row.id;
        block.groupId = group.id;
        if (!block.manual) block.y = defaultY;
        block.groupData = cloneGenerationGroup(group);
        nextBlocks.push(block);
      });
    });
  });

  const keepIds = new Set(nextBlocks.map((block) => block.id));
  state.blocks = state.blocks
    .filter(
      (block) => block.role !== "generation-group" || keepIds.has(block.id)
    )
    .concat(nextBlocks.filter((block) => !state.blocks.includes(block)));
  normalizeGenerationBlockPositions();
}

function getDefaultGenerationX(side, groupIndex) {
  const step = 120;
  return side === "left" ? 280 - groupIndex * step : 620 + groupIndex * step;
}

function getGenerationBaseY() {
  const mainBlocks = state.blocks
    .filter((block) => block.role === "main-block")
    .sort((a, b) => a.mainIndex - b.mainIndex);
  return getGenerationBaseYFromBlocks(
    mainBlocks,
    Number(els.mainSize.value) || 74
  );
}

function getGenerationBaseYFromBlocks(mainBlocks, mainSize) {
  const secondBlock = mainBlocks.find(
    (block) => block.mainIndex === 1 && splitMainColumns(block.text).length
  );
  if (secondBlock) return secondBlock.y;

  const firstVisible = mainBlocks.find(
    (block) => splitMainColumns(block.text).length
  );
  if (firstVisible) {
    const layout = buildMainBlockLayout(firstVisible);
    return Math.round(
      firstVisible.y + layout.height + getMainBlockGap(mainSize)
    );
  }

  return 620;
}

function getGenerationRowGap(size) {
  return Math.max(18, Math.round(size * 0.8));
}

function getGenerationRowHeight(row, side, size) {
  if (!row?.groups?.length) return Math.round(size * 3);
  return Math.max(
    ...row.groups.map((group) => {
      const metrics = estimateBlockMetrics({
        role: "generation-group",
        size,
        gap: 3,
        side,
        groupData: group,
      });
      return metrics.h;
    })
  );
}

function getGenerationRowYMap(
  side,
  baseY = getGenerationBaseY(),
  size = getGenerationFontSize()
) {
  const map = new Map();
  let cursorY = baseY;
  const rowGap = getGenerationRowGap(size);
  (state.groupRows[side] || []).forEach((row) => {
    map.set(row.id, Math.round(cursorY));
    cursorY += getGenerationRowHeight(row, side, size) + rowGap;
  });
  return map;
}

function normalizeGenerationBlockPositions() {
  const centralBlocks = state.blocks.filter(
    (block) => block.role === "main-block"
  );
  if (!centralBlocks.length) return;
  const centralBounds = centralBlocks.reduce(
    (bounds, block) => {
      const metrics = estimateBlockMetrics(block);
      return {
        left: Math.min(bounds.left, block.x + metrics.x),
        right: Math.max(bounds.right, block.x + metrics.x + metrics.w),
      };
    },
    { left: Infinity, right: -Infinity }
  );
  const sideGap = 30;
  const groupGap = 16;

  ["right", "left"].forEach((side) => {
    const rows = state.groupRows[side] || [];
    rows.forEach((row) => {
      const orderedIds = row.groups.map((group) => `${side}-${group.id}`);
      const blocks = orderedIds
        .map((id) => state.blocks.find((block) => block.id === id))
        .filter(Boolean);
      if (side === "right") {
        let cursor = centralBounds.right + sideGap;
        blocks.forEach((block) => {
          const metrics = estimateBlockMetrics(block);
          if (!block.manual) {
            block.x = Math.round(cursor - metrics.x);
          }
          cursor = Math.max(cursor, block.x + metrics.x + metrics.w + groupGap);
        });
      } else {
        let cursor = centralBounds.left - sideGap;
        blocks.forEach((block) => {
          const metrics = estimateBlockMetrics(block);
          if (!block.manual) {
            block.x = Math.round(cursor - metrics.x - metrics.w);
          }
          cursor = Math.min(cursor, block.x + metrics.x - groupGap);
        });
      }
    });
  });
}

function syncFormToBlocks(options = {}) {
  syncMainFieldsToBlocks();
  syncGroupRowsToBlocks();
  if (!state.blocks.some((block) => block.id === state.selectedId)) {
    state.selectedId = null;
  }
  renderCanvas();
  updateSelectionHint();
  if (options.save !== false) scheduleSave();
}

function generateLayout(options = {}) {
  readMainBlocksFromEditor();
  readGroupRowsFromEditor();
  const mainSize = Number(els.mainSize.value) || 74;
  const smallSize = getGenerationFontSize();
  let mainY = 230;
  const blocks = state.mainBlocks.map((item, index) => {
    const block = makeMainBlock(item, index, mainY, mainSize);
    const layout = buildMainBlockLayout(block);
    mainY += layout.height + getMainBlockGap(mainSize);
    return block;
  });
  const generationBaseY = getGenerationBaseYFromBlocks(blocks, mainSize);

  const rowYMaps = {
    left: getGenerationRowYMap("left", generationBaseY, smallSize),
    right: getGenerationRowYMap("right", generationBaseY, smallSize),
  };

  ["left", "right"].forEach((side) => {
    state.groupRows[side].forEach((row) => {
      row.groups.forEach((group, groupIndex) => {
        blocks.push(
          makeBlock({
            id: `${side}-${group.id}`,
            x: getDefaultGenerationX(side, groupIndex),
            y: rowYMaps[side].get(row.id) ?? generationBaseY,
            size: smallSize,
            gap: 3,
            weight: 700,
            role: "generation-group",
            side,
            rowId: row.id,
            groupId: group.id,
            groupData: cloneGenerationGroup(group),
          })
        );
      });
    });
  });

  state.blocks = blocks;
  normalizeGenerationBlockPositions();
  state.selectedId = null;
  state.viewport.scrollLeft = null;
  state.viewport.scrollTop = null;
  state.viewport.restored = false;
  renderCanvas();
  updateSelectionHint();
  saveProject(options.toastMessage);
}

function resetLayout(button) {
  button.blur();
  clearUndoStack();
  generateLayout({ toastMessage: "已重置布局" });
}

function clampZoom(value) {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function getFitZoom() {
  if (!els.canvasWrap) return 1;
  const widthZoom = els.canvasWrap.clientWidth / state.canvasWidth;
  const heightZoom = els.canvasWrap.clientHeight / state.layoutHeight;
  return clampZoom(Math.min(1, widthZoom, heightZoom));
}

function updateZoomDisplay() {
  if (!els.zoomValue) return;
  els.zoomValue.value = `${Math.round(state.viewport.zoom * 100)}%`;
  els.zoomValue.textContent = els.zoomValue.value;
}

function applyCanvasSize() {
  const zoom = clampZoom(state.viewport.zoom);
  state.viewport.zoom = zoom;
  const width = Math.round(state.canvasWidth * zoom);
  const height = Math.round(state.layoutHeight * zoom);
  if (els.canvasFrame) {
    els.canvasFrame.style.width = `${width}px`;
    els.canvasFrame.style.height = `${height}px`;
  }
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  updateZoomDisplay();
}

function setViewportZoom(nextZoom, options = {}) {
  if (!els.canvasWrap) return;
  const previousZoom = state.viewport.zoom || 1;
  const centerX =
    (els.canvasWrap.scrollLeft + els.canvasWrap.clientWidth / 2) / previousZoom;
  const centerY =
    (els.canvasWrap.scrollTop + els.canvasWrap.clientHeight / 2) / previousZoom;
  state.viewport.zoom = clampZoom(nextZoom);
  renderCanvas();
  if (options.keepCenter !== false) {
    els.canvasWrap.scrollLeft = Math.max(
      0,
      Math.round(centerX * state.viewport.zoom - els.canvasWrap.clientWidth / 2)
    );
    els.canvasWrap.scrollTop = Math.max(
      0,
      Math.round(
        centerY * state.viewport.zoom - els.canvasWrap.clientHeight / 2
      )
    );
  }
  captureViewportScroll();
  saveProject(options.toastMessage);
}

function fitViewport() {
  state.viewport.zoom = getFitZoom();
  state.viewport.scrollLeft = null;
  state.viewport.scrollTop = null;
  state.viewport.restored = false;
  renderCanvas();
  saveProject("已适配画布");
}

function captureViewportScroll() {
  if (!els.canvasWrap) return;
  state.viewport.scrollLeft = els.canvasWrap.scrollLeft;
  state.viewport.scrollTop = els.canvasWrap.scrollTop;
}

function getDefaultViewportScroll() {
  if (!els.canvasWrap) return { left: 0, top: 0 };
  return {
    left: Math.max(
      0,
      Math.round((els.canvasWrap.scrollWidth - els.canvasWrap.clientWidth) / 2)
    ),
    top: 0,
  };
}

function restoreViewportScroll() {
  if (!els.canvasWrap) return;
  const fallback = getDefaultViewportScroll();
  const left = Number.isFinite(state.viewport.scrollLeft)
    ? state.viewport.scrollLeft
    : fallback.left;
  const top = Number.isFinite(state.viewport.scrollTop)
    ? state.viewport.scrollTop
    : fallback.top;
  isRestoringScroll = true;
  els.canvasWrap.scrollLeft = Math.max(0, left);
  els.canvasWrap.scrollTop = Math.max(0, top);
  isRestoringScroll = false;
  captureViewportScroll();
  state.viewport.restored = true;
}

function renderCanvas() {
  state.layoutHeight = calculateCanvasHeight();
  const zoom = clampZoom(state.viewport.zoom);
  state.canvasWidth = Math.max(
    calculateCanvasWidth(),
    Math.ceil((els.canvasWrap?.clientWidth || 0) / zoom)
  );
  state.layoutHeight = Math.max(
    state.layoutHeight,
    Math.ceil((els.canvasWrap?.clientHeight || 0) / zoom)
  );
  canvas.setAttribute(
    "viewBox",
    `0 0 ${state.canvasWidth} ${state.layoutHeight}`
  );
  applyCanvasSize();
  canvas.innerHTML = "";
  drawBase();
  state.blocks.forEach(drawBlock);
  restoreViewportScroll();
}

function calculateCanvasHeight() {
  const bottom = state.blocks.reduce((max, block) => {
    const metrics = estimateBlockMetrics(block);
    return Math.max(max, block.y + metrics.y + metrics.h);
  }, 0);
  return Math.max(BASE_HEIGHT, Math.ceil(bottom + 120));
}

function calculateCanvasWidth() {
  const right = state.blocks.reduce((max, block) => {
    const metrics = estimateBlockMetrics(block);
    return Math.max(max, block.x + metrics.x + metrics.w);
  }, 0);
  return Math.max(CANVAS_WIDTH, Math.ceil(right + 120));
}

function drawBase() {
  const height = state.layoutHeight;
  const width = state.canvasWidth;
  canvas.appendChild(rect(0, 0, width, height, "#050604", "none", 0));

  for (let x = 0; x <= width; x += 50) {
    canvas.appendChild(line(x, 0, x, height, "grid-line"));
  }
  for (let y = 0; y <= height; y += 50) {
    canvas.appendChild(line(0, y, width, y, "grid-line"));
  }

  canvas.appendChild(line(CENTER_X, 0, CENTER_X, height, "guide-line"));
  canvas.appendChild(line(160, 0, 160, height, "guide-line"));
  canvas.appendChild(line(740, 0, 740, height, "guide-line"));
}

function rect(x, y, width, height, fill, stroke, strokeWidth) {
  const item = document.createElementNS(svgNS, "rect");
  item.setAttribute("x", x);
  item.setAttribute("y", y);
  item.setAttribute("width", width);
  item.setAttribute("height", height);
  item.setAttribute("fill", fill);
  item.setAttribute("stroke", stroke);
  item.setAttribute("stroke-width", strokeWidth);
  return item;
}

function line(x1, y1, x2, y2, className) {
  const item = document.createElementNS(svgNS, "line");
  item.setAttribute("x1", x1);
  item.setAttribute("y1", y1);
  item.setAttribute("x2", x2);
  item.setAttribute("y2", y2);
  item.setAttribute("class", className);
  return item;
}

function drawBlock(block) {
  const group = document.createElementNS(svgNS, "g");
  group.classList.add("block");
  if (block.locked) group.classList.add("locked-block");
  if (state.selectedId === block.id) group.classList.add("selected");
  group.dataset.id = block.id;
  group.setAttribute("transform", `translate(${block.x}, ${block.y})`);

  const metrics = estimateBlockMetrics(block);
  if (!block.locked) {
    const hit = rect(
      metrics.x,
      metrics.y,
      metrics.w,
      metrics.h,
      "transparent",
      "transparent",
      1
    );
    hit.classList.add("hitbox");
    group.appendChild(hit);
  }

  if (block.role === "generation-group") {
    drawGenerationGroup(group, block);
  } else if (block.role === "main-block") {
    drawMainBlock(group, block);
  } else if (block.orientation === "horizontal") {
    drawHorizontalText(group, block);
  } else {
    drawVerticalText(group, block);
  }

  if (!block.locked) group.addEventListener("pointerdown", startDrag);
  canvas.appendChild(group);
}

function buildGenerationLayout(block) {
  const size = block.size;
  const gap = block.gap ?? 3;
  const sourceBlocks = block.groupData?.blocks?.length
    ? block.groupData.blocks
    : [];
  const orderedBlocks =
    block.side === "left" ? [...sourceBlocks].reverse() : [...sourceBlocks];
  const originalPrefix =
    sourceBlocks.length > 1
      ? longestCommonPrefix(sourceBlocks.map((item) => item.label))
      : sourceBlocks[0]?.label || "";
  const prefix =
    block.side === "left" ? reverseText(originalPrefix) : originalPrefix;
  const hasPrefixRow = Boolean(prefix);
  const hasSingleBlock = sourceBlocks.length === 1;
  const displayBlocks = orderedBlocks.map((item) => {
    const rawDiff = hasSingleBlock
      ? ""
      : originalPrefix
      ? item.label.slice(originalPrefix.length)
      : item.label;
    const diff = block.side === "left" ? reverseText(rawDiff) : rawDiff;
    const names = splitNames(item.names);
    const orderedNames = block.side === "left" ? names.reverse() : names;
    return {
      diff,
      nameClusters: buildNameClusters(orderedNames),
    };
  });
  const lineStep = Math.max(size + gap, Math.round(size * 1.35));
  const nameGap = Math.max(size + 4, Math.round(size * 1.18));
  const clusterGap = Math.max(8, Math.round(size * 0.45));
  const blockGap = Math.max(10, Math.round(size * 0.45));
  const hasDiffRow = displayBlocks.some((item) => item.diff);
  const clusterLayouts = displayBlocks.map((item) => {
    const clusters = item.nameClusters.length
      ? item.nameClusters
      : [{ prefix: "", suffixes: [""] }];
    const widths = clusters.map((cluster) => {
      const visibleSuffixCount = Math.max(
        1,
        cluster.suffixes.filter(Boolean).length
      );
      return Math.max(size, (visibleSuffixCount - 1) * nameGap + size);
    });
    const totalWidth =
      widths.reduce((sum, itemWidth) => sum + itemWidth, 0) +
      Math.max(0, widths.length - 1) * clusterGap;
    let cursor = -totalWidth / 2;
    return clusters.map((cluster, index) => {
      const clusterWidth = widths[index];
      const center = cursor + clusterWidth / 2;
      cursor += clusterWidth + clusterGap;
      return { ...cluster, center, width: clusterWidth };
    });
  });
  const unitWidths = displayBlocks.map((item, index) => {
    const clusters = clusterLayouts[index] || [];
    const namesWidth = clusters.length
      ? clusters.reduce((sum, cluster) => sum + cluster.width, 0) +
        Math.max(0, clusters.length - 1) * clusterGap
      : size;
    const diffWidth = Math.max(size, [...item.diff].length * size);
    return Math.max(namesWidth, diffWidth);
  });
  const width = Math.max(
    size * 2,
    unitWidths.reduce((sum, item) => sum + item, 0) +
      Math.max(0, unitWidths.length - 1) * blockGap
  );
  let cursor = -width / 2;
  const units = displayBlocks.map((item, index) => {
    const unitWidth = unitWidths[index];
    const center = cursor + unitWidth / 2;
    cursor += unitWidth + blockGap;
    return {
      ...item,
      clusters: clusterLayouts[index].map((cluster) => ({
        ...cluster,
        center: center + cluster.center,
      })),
      center,
      width: unitWidth,
    };
  });
  const diffY = hasPrefixRow ? lineStep + 8 : 0;
  const namesY = hasDiffRow
    ? diffY + lineStep + 8
    : hasPrefixRow
    ? lineStep + 8
    : lineStep + 8;
  const maxNameLength = Math.max(
    1,
    ...units.map((item) => {
      return Math.max(
        1,
        ...item.clusters.map((cluster) => {
          const prefixLength = [...cluster.prefix].length;
          const suffixLength = Math.max(
            0,
            ...cluster.suffixes.map((name) => [...name].length)
          );
          return prefixLength + suffixLength;
        })
      );
    })
  );
  const height = namesY + maxNameLength * lineStep + 10;
  return {
    prefix,
    units,
    nameGap,
    lineStep,
    namesY,
    diffY,
    size,
    gap,
    width,
    height,
    x: -width / 2,
    y: -size * 0.25,
  };
}

function drawGenerationGroup(group, block) {
  const layout = buildGenerationLayout(block);
  if (layout.prefix) {
    drawText(group, layout.prefix, 0, 0, block, {
      size: block.size + 2,
      weight: 800,
      anchor: "middle",
      baseline: "hanging",
    });
  }
  layout.units.forEach((unit) => {
    if (unit.diff) {
      drawText(group, unit.diff, unit.center, layout.diffY, block, {
        size: block.size,
        weight: 800,
        anchor: "middle",
        baseline: "hanging",
      });
    }
    unit.clusters.forEach((cluster) => {
      [...cluster.prefix].forEach((char, charIndex) => {
        drawText(
          group,
          char,
          cluster.center,
          layout.namesY + charIndex * layout.lineStep,
          block,
          {
            size: block.size,
            weight: block.weight,
            anchor: "middle",
            baseline: "hanging",
          }
        );
      });
      const suffixY =
        layout.namesY + [...cluster.prefix].length * layout.lineStep;
      const visibleSuffixes = cluster.suffixes.filter(Boolean);
      visibleSuffixes.forEach((name, nameIndex) => {
        const x =
          cluster.center +
          (nameIndex - (visibleSuffixes.length - 1) / 2) * layout.nameGap;
        [...name].forEach((char, charIndex) => {
          drawText(
            group,
            char,
            x,
            suffixY + charIndex * layout.lineStep,
            block,
            {
              size: block.size,
              weight: block.weight,
              anchor: "middle",
              baseline: "hanging",
            }
          );
        });
      });
    });
  });
}

function drawMainBlock(group, block) {
  const layout = buildMainBlockLayout(block);
  layout.columns.forEach((text, columnIndex) => {
    const x = getCenteredColumnX(
      columnIndex,
      layout.columns.length,
      0,
      layout.columnGap
    );
    [...text].forEach((char, charIndex) => {
      drawText(group, char, x, charIndex * layout.lineStep, block, {
        size: layout.size,
        weight: block.weight,
        anchor: "middle",
        baseline: "hanging",
      });
    });
  });
}

function drawHorizontalText(group, block) {
  let x = 0;
  [...block.text].forEach((char) => {
    drawText(group, char, x, 0, block, {
      anchor: "middle",
      baseline: "middle",
    });
    x += block.size + block.gap;
  });
  group.setAttribute(
    "transform",
    `translate(${block.x - x / 2 + block.size / 2}, ${block.y})`
  );
}

function drawVerticalText(group, block) {
  [...block.text].forEach((char, index) => {
    drawText(group, char, 0, index * (block.size + block.gap), block, {
      anchor: "middle",
      baseline: "hanging",
    });
  });
}

function drawText(group, value, x, y, block, options = {}) {
  const text = document.createElementNS(svgNS, "text");
  text.textContent = value;
  text.setAttribute("x", x);
  text.setAttribute("y", y);
  text.setAttribute("fill", block.color);
  text.setAttribute("font-size", options.size || block.size);
  text.setAttribute("font-weight", options.weight || block.weight);
  text.setAttribute("font-family", "Songti SC, STSong, serif");
  text.setAttribute("text-anchor", options.anchor || "middle");
  text.setAttribute("dominant-baseline", options.baseline || "hanging");
  group.appendChild(text);
}

function estimateBlockMetrics(block) {
  if (block.role === "generation-group") {
    const layout = buildGenerationLayout(block);
    return {
      x: layout.x - 10,
      y: layout.y - 10,
      w: layout.width + 20,
      h: layout.height + 20,
    };
  }
  if (block.role === "main-block") {
    const layout = buildMainBlockLayout(block);
    return {
      x: layout.x - 6,
      y: layout.y,
      w: layout.width + 12,
      h: layout.height,
    };
  }
  if (block.orientation === "horizontal") {
    const width = [...block.text].length * (block.size + block.gap);
    return {
      x: -block.size,
      y: -block.size,
      w: width + block.size,
      h: block.size * 1.6,
    };
  }
  return {
    x: -block.size * 0.75,
    y: -8,
    w: block.size * 1.5,
    h: [...block.text].length * (block.size + block.gap) + 12,
  };
}

function getPoint(event) {
  const point = canvas.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  return point.matrixTransform(canvas.getScreenCTM().inverse());
}

function isBlockTarget(target) {
  return Boolean(target?.closest?.(".block"));
}

function isDraggableBlockTarget(target) {
  const block = target?.closest?.(".block");
  return Boolean(block && !block.classList.contains("locked-block"));
}

function startViewportPan(event) {
  if (event.button !== 0 || isTypingTarget(event.target)) return;
  if (isDraggableBlockTarget(event.target)) return;
  clearSelection();
  if (isBlockTarget(event.target)) return;
  event.preventDefault();
  state.pan = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    scrollLeft: els.canvasWrap.scrollLeft,
    scrollTop: els.canvasWrap.scrollTop,
  };
  els.canvasWrap.classList.add("panning");
  els.canvasWrap.setPointerCapture(event.pointerId);
}

function moveViewportPan(event) {
  if (!state.pan) return;
  event.preventDefault();
  els.canvasWrap.scrollLeft =
    state.pan.scrollLeft - (event.clientX - state.pan.x);
  els.canvasWrap.scrollTop =
    state.pan.scrollTop - (event.clientY - state.pan.y);
  captureViewportScroll();
  scheduleSave();
}

function finishViewportPan() {
  if (state.pan) saveProject();
  state.pan = null;
  els.canvasWrap?.classList.remove("panning");
}

function startDrag(event) {
  const id = event.currentTarget.dataset.id;
  const block = state.blocks.find((item) => item.id === id);
  if (!block || block.locked) return;
  event.stopPropagation();
  state.selectedId = id;
  const point = getPoint(event);
  state.drag = {
    id,
    dx: point.x - block.x,
    dy: point.y - block.y,
    before: makeMoveSnapshot(block),
  };
  event.currentTarget.setPointerCapture(event.pointerId);
  renderCanvas();
  updateSelectionHint();
}

canvas.addEventListener("pointermove", (event) => {
  if (!state.drag) return;
  const block = state.blocks.find((item) => item.id === state.drag.id);
  const point = getPoint(event);
  block.x = Math.round(point.x - state.drag.dx);
  block.y = Math.round(point.y - state.drag.dy);
  block.manual = true;
  renderCanvas();
  scheduleSave();
});

function finishDrag() {
  if (state.drag) {
    const block = state.blocks.find((item) => item.id === state.drag.id);
    pushMoveUndo(state.drag.before, makeMoveSnapshot(block));
    saveProject();
  }
  state.drag = null;
}

els.canvasWrap.addEventListener("pointerdown", startViewportPan);
els.canvasWrap.addEventListener("pointermove", moveViewportPan);
els.canvasWrap.addEventListener("pointerup", finishViewportPan);
els.canvasWrap.addEventListener("pointercancel", finishViewportPan);
els.canvasWrap.addEventListener("scroll", () => {
  if (isRestoringScroll) return;
  captureViewportScroll();
  scheduleSave();
});
canvas.addEventListener("pointerup", finishDrag);
window.addEventListener("pointerup", finishDrag);
window.addEventListener("pointercancel", finishDrag);
document.addEventListener("keydown", nudgeSelectedBlock);
document.addEventListener("keyup", (event) => {
  if (event.key === keyHold.key) {
    const block = state.blocks.find((item) => item.id === keyMoveSnapshot?.id);
    pushMoveUndo(keyMoveSnapshot, makeMoveSnapshot(block));
    keyMoveSnapshot = null;
    keyHold = { key: "", startedAt: 0 };
  }
});
window.addEventListener("resize", renderCanvas);

function exportSvg() {
  const clone = canvas.cloneNode(true);
  clone.setAttribute(
    "viewBox",
    `0 0 ${state.canvasWidth} ${state.layoutHeight}`
  );
  clone.style.width = `${state.canvasWidth}px`;
  clone.style.height = `${state.layoutHeight}px`;
  clone.querySelectorAll(".selected .hitbox").forEach((node) => {
    node.setAttribute("fill", "transparent");
    node.setAttribute("stroke", "transparent");
  });
  const source = `<?xml version="1.0" encoding="UTF-8"?>\n${clone.outerHTML}`;
  download(new Blob([source], { type: "image/svg+xml" }), "碑文排版.svg");
}

function exportPng() {
  const serializer = new XMLSerializer();
  const clone = canvas.cloneNode(true);
  clone.setAttribute(
    "viewBox",
    `0 0 ${state.canvasWidth} ${state.layoutHeight}`
  );
  clone.style.width = `${state.canvasWidth}px`;
  clone.style.height = `${state.layoutHeight}px`;
  const source = serializer.serializeToString(clone);
  const image = new Image();
  const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  image.onload = () => {
    const out = document.createElement("canvas");
    const scale = 2;
    out.width = Math.round(state.canvasWidth * scale);
    out.height = Math.round(state.layoutHeight * scale);
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(image, 0, 0, out.width, out.height);
    URL.revokeObjectURL(url);
    out.toBlob((pngBlob) => download(pngBlob, "碑文排版.png"), "image/png");
  };
  image.src = url;
}

function download(blob, filename) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function addRow() {
  resetPendingDelete();
  clearUndoStack();
  readGroupRowsFromEditor();
  state.groupRows[state.activeGroupSide].push({
    id: makeId("row"),
    groups: [],
  });
  renderGroupsEditor();
  syncFormToBlocks();
}

function addGroup(rowId) {
  resetPendingDelete();
  clearUndoStack();
  readGroupRowsFromEditor();
  const row = state.groupRows[state.activeGroupSide].find(
    (item) => item.id === rowId
  );
  if (!row) return;
  row.groups.push({
    id: makeId("group"),
    blocks: [{ id: makeId("block"), label: "孙", names: "姓名一、姓名二" }],
  });
  renderGroupsEditor();
  syncFormToBlocks();
}

function addGenerationBlock(rowId, groupId) {
  resetPendingDelete();
  clearUndoStack();
  readGroupRowsFromEditor();
  const row = state.groupRows[state.activeGroupSide].find(
    (item) => item.id === rowId
  );
  const group = row?.groups.find((item) => item.id === groupId);
  if (!group) return;
  group.blocks.push({
    id: makeId("block"),
    label: "孙女",
    names: "姓名一、姓名二",
  });
  renderGroupsEditor();
  syncFormToBlocks();
}

function removeRow(rowId) {
  clearUndoStack();
  readGroupRowsFromEditor();
  state.groupRows[state.activeGroupSide] = state.groupRows[
    state.activeGroupSide
  ].filter((row) => row.id !== rowId);
  renderGroupsEditor();
  syncFormToBlocks();
}

function removeGroup(rowId, groupId) {
  clearUndoStack();
  readGroupRowsFromEditor();
  const row = state.groupRows[state.activeGroupSide].find(
    (item) => item.id === rowId
  );
  if (!row) return;
  row.groups = row.groups.filter((group) => group.id !== groupId);
  renderGroupsEditor();
  syncFormToBlocks();
}

function removeGenerationBlock(rowId, groupId, blockId) {
  clearUndoStack();
  readGroupRowsFromEditor();
  const row = state.groupRows[state.activeGroupSide].find(
    (item) => item.id === rowId
  );
  const group = row?.groups.find((item) => item.id === groupId);
  if (!group) return;
  if (group.blocks.length <= 1) {
    row.groups = row.groups.filter((item) => item.id !== groupId);
    renderGroupsEditor();
    syncFormToBlocks();
    return;
  }
  group.blocks = group.blocks.filter((block) => block.id !== blockId);
  renderGroupsEditor();
  syncFormToBlocks();
}

function addMainBlock() {
  resetPendingDelete();
  clearUndoStack();
  readMainBlocksFromEditor();
  state.mainBlocks.push({ id: makeId("main-block"), text: "" });
  renderMainBlocksEditor();
  syncFormToBlocks();
  saveProject();
}

function moveMainBlock(blockId, direction) {
  resetPendingDelete();
  clearUndoStack();
  readMainBlocksFromEditor();
  const index = state.mainBlocks.findIndex((block) => block.id === blockId);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= state.mainBlocks.length)
    return;
  const nextBlocks = [...state.mainBlocks];
  [nextBlocks[index], nextBlocks[nextIndex]] = [
    nextBlocks[nextIndex],
    nextBlocks[index],
  ];
  state.mainBlocks = normalizeMainBlocks(nextBlocks);
  renderMainBlocksEditor();
  syncFormToBlocks();
  saveProject();
}

function removeMainBlock(blockId) {
  clearUndoStack();
  readMainBlocksFromEditor();
  if (state.mainBlocks.length <= 2) return;
  state.mainBlocks = normalizeMainBlocks(
    state.mainBlocks.filter((block) => block.id !== blockId)
  );
  renderMainBlocksEditor();
  syncFormToBlocks();
  saveProject();
}

els.groupTabs.addEventListener("click", (event) => {
  const side = event.target.dataset.side;
  if (!side || side === state.activeGroupSide) return;
  resetPendingDelete();
  readGroupRowsFromEditor();
  state.activeGroupSide = side;
  renderGroupsEditor();
  saveProject();
});

els.addMainBlock.addEventListener("click", addMainBlock);

els.mainBlocks.addEventListener("input", () => {
  resetPendingDelete();
  syncFormToBlocks();
});
els.mainBlocks.addEventListener("change", () => {
  syncFormToBlocks();
  saveProject();
});
els.mainBlocks.addEventListener("click", (event) => {
  const action = event.target.dataset.mainAction;
  const blockId = event.target.dataset.mainBlockId;
  if (!action || !blockId) return;
  if (action === "move-up") moveMainBlock(blockId, -1);
  if (action === "move-down") moveMainBlock(blockId, 1);
  if (action === "remove") {
    readMainBlocksFromEditor();
    const block = state.mainBlocks.find((item) => item.id === blockId);
    if (
      requestDeleteConfirmation(
        `main-block:${blockId}`,
        event.target,
        hasMainBlockData(block)
      )
    ) {
      removeMainBlock(blockId);
    }
  }
});

document.getElementById("addRow").addEventListener("click", addRow);

els.groups.addEventListener("input", () => {
  resetPendingDelete();
  syncFormToBlocks();
});
els.groups.addEventListener("change", () => {
  syncFormToBlocks();
  saveProject();
});
els.groups.addEventListener("click", (event) => {
  const action = event.target.dataset.action;
  if (!action) return;
  if (action === "add-group") addGroup(event.target.dataset.rowId);
  if (action === "add-block")
    addGenerationBlock(
      event.target.dataset.rowId,
      event.target.dataset.groupId
    );
  if (action === "remove-row") {
    readGroupRowsFromEditor();
    const row = state.groupRows[state.activeGroupSide].find(
      (item) => item.id === event.target.dataset.rowId
    );
    if (
      requestDeleteConfirmation(
        `row:${state.activeGroupSide}:${event.target.dataset.rowId}`,
        event.target,
        hasGenerationRowData(row)
      )
    ) {
      removeRow(event.target.dataset.rowId);
    }
  }
  if (action === "remove-group") {
    readGroupRowsFromEditor();
    const row = state.groupRows[state.activeGroupSide].find(
      (item) => item.id === event.target.dataset.rowId
    );
    const group = row?.groups.find(
      (item) => item.id === event.target.dataset.groupId
    );
    if (
      requestDeleteConfirmation(
        `group:${state.activeGroupSide}:${event.target.dataset.groupId}`,
        event.target,
        hasGenerationGroupData(group)
      )
    ) {
      removeGroup(event.target.dataset.rowId, event.target.dataset.groupId);
    }
  }
  if (action === "remove-block") {
    readGroupRowsFromEditor();
    const row = state.groupRows[state.activeGroupSide].find(
      (item) => item.id === event.target.dataset.rowId
    );
    const group = row?.groups.find(
      (item) => item.id === event.target.dataset.groupId
    );
    const block = group?.blocks.find(
      (item) => item.id === event.target.dataset.blockId
    );
    if (
      requestDeleteConfirmation(
        `block:${state.activeGroupSide}:${event.target.dataset.blockId}`,
        event.target,
        hasGenerationBlockData(block)
      )
    ) {
      removeGenerationBlock(
        event.target.dataset.rowId,
        event.target.dataset.groupId,
        event.target.dataset.blockId
      );
    }
  }
});

[els.mainSize, els.smallSize].forEach((input) => {
  input.addEventListener("input", syncFormToBlocks);
  input.addEventListener("change", () => {
    syncFormToBlocks();
    saveProject();
  });
});

document.getElementById("exportSvg").addEventListener("click", exportSvg);
document.getElementById("exportPng").addEventListener("click", exportPng);
document
  .getElementById("exportProject")
  .addEventListener("click", exportProjectJson);
document
  .getElementById("importProject")
  .addEventListener("click", () => els.projectFile.click());
document
  .getElementById("resetLayout")
  .addEventListener("click", (event) => resetLayout(event.currentTarget));
document.getElementById("undoMove").addEventListener("click", undoLastMove);
document.getElementById("zoomOut").addEventListener("click", () => {
  setViewportZoom(state.viewport.zoom - ZOOM_STEP, {
    toastMessage: "已缩小画布",
  });
});
document.getElementById("zoomIn").addEventListener("click", () => {
  setViewportZoom(state.viewport.zoom + ZOOM_STEP, {
    toastMessage: "已放大画布",
  });
});
document.getElementById("zoomFit").addEventListener("click", fitViewport);
document.getElementById("clearSaved").addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEY);
  alert("已清空自动保存。");
});
els.projectFile.addEventListener("change", (event) => {
  importProjectJson(event.target.files?.[0]);
});

renderMainBlocksEditor();
renderGroupsEditor();
updateUndoButton();
if (!restoreProject()) {
  generateLayout();
}
