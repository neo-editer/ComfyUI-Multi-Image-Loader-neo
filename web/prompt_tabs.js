/**
 * neo - Multi-Tab Prompt — frontend extension
 *
 * Turns the internal `tabs_json` + `active_tab` widgets into a native-style
 * multiline prompt editor with clickable tabs:
 *
 *   [ 1 ][ 2 ][ + ]
 *   ┌──────────────────────────────────────┐
 *   │ prompt text for the active tab       │
 *   │                                      │
 *   └──────────────────────────────────────┘
 *   Output → 2                        128 chars
 *
 * - Click a tab to make it active (its text becomes the node's STRING output).
 * - `+` adds a new tab; `×` removes a tab (the last remaining tab stays).
 * - Double-click a tab label (or press F2) to rename it.
 * - Every tab and the active index are persisted in the workflow via the
 *   hidden widgets, so nothing is lost on save/reload.
 */

import { app } from "../../scripts/app.js";

const NODE_TYPE = "NeoPromptTabs";
const DOM_WIDGET_NAME = "prompt_tabs_ui";
const TABS_WIDGET = "tabs_json";
const ACTIVE_WIDGET = "active_tab";
const MAX_TABS = 64;
const MAX_NAME_LEN = 40;
const HIDDEN_WIDGETS = new Set([TABS_WIDGET, ACTIVE_WIDGET]);

// Classic canvas layout constants (same approach as the other neo nodes).
const NODE_HEADER_H = 30;
const NODE_SLOT_H = 22;
const NODE_PADDING_V = 12;
const MIN_EDITOR_H = 120;
const DEFAULT_NODE_W = 380;
const DEFAULT_NODE_H = 330;
const MIN_NODE_W = 280;
const MIN_NODE_H = 200;

// ─── styles ──────────────────────────────────────────────────────────────────

function injectStyles() {
  if (document.getElementById("npt-style")) return;
  const style = document.createElement("style");
  style.id = "npt-style";
  style.textContent = `
    .npt-root{display:flex;flex-direction:column;gap:5px;box-sizing:border-box;height:100%;
      min-height:0;padding:5px 4px 3px;font:11px/1.35 system-ui,-apple-system,sans-serif;
      color:#d8d8d8;user-select:none}
    .npt-bar{display:flex;align-items:stretch;gap:4px;flex:0 0 auto;min-width:0}
    .npt-tabs{display:flex;align-items:flex-end;gap:2px;flex:1 1 auto;min-width:0;overflow-x:auto;
      overflow-y:hidden;scrollbar-width:thin;padding-bottom:1px}
    .npt-tabs::-webkit-scrollbar{height:4px}
    .npt-tabs::-webkit-scrollbar-thumb{background:#444;border-radius:2px}
    .npt-tab{display:flex;align-items:center;gap:2px;flex:0 0 auto;max-width:180px;
      background:#2a2a2a;color:#9f9f9f;border:1px solid #3d3d3d;border-bottom-color:#4a4a4a;
      border-radius:5px 5px 0 0;padding:4px 5px 4px 8px;cursor:pointer;outline:none;
      transition:background .1s,color .1s,border-color .1s}
    .npt-tab:hover{background:#323232;color:#d0d0d0}
    .npt-tab.active{background:#34495e;color:#fff;border-color:#5a8fc4;
      box-shadow:inset 0 2px 0 #6aa6e0;font-weight:600}
    .npt-tab:focus-visible{box-shadow:0 0 0 1px #6aa6e0}
    .npt-tab-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;
      line-height:16px;max-width:124px}
    .npt-x{flex:0 0 auto;width:16px;height:16px;padding:0;margin:0;border:0;border-radius:3px;
      background:transparent;color:#8a8a8a;font:12px/16px system-ui,sans-serif;cursor:pointer;
      text-align:center}
    .npt-tab:hover .npt-x,.npt-tab.active .npt-x{color:#b8c8d8}
    .npt-x:hover{background:#8a3030;color:#fff!important}
    .npt-add{flex:0 0 auto;width:26px;margin-bottom:1px;padding:0;border:1px solid #4a7ba8;
      border-radius:4px;background:#2d4a6b;color:#dce9f7;font:600 16px/1 system-ui,sans-serif;
      cursor:pointer}
    .npt-add:hover:not(:disabled){background:#37608a;color:#fff}
    .npt-add:disabled{opacity:.4;cursor:default}
    .npt-rename{width:96px;min-width:48px;max-width:140px;box-sizing:border-box;background:#181818;
      color:#fff;border:1px solid #6aa6e0;border-radius:3px;padding:1px 4px;
      font:600 11px/15px system-ui,-apple-system,sans-serif;outline:none;user-select:text}
    .npt-text{flex:1 1 auto;width:100%;min-height:60px;box-sizing:border-box;resize:none;
      background:#1d1d1d;color:#dcdcdc;border:1px solid #444;border-radius:4px;padding:7px 8px;
      font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;outline:none;
      user-select:text;white-space:pre-wrap;tab-size:4}
    .npt-text::placeholder{color:#666}
    .npt-text:focus{border-color:#5a8fc4}
    .npt-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:0 0 auto;
      min-height:13px;font-size:10px;color:#7d8d9d;line-height:1.2}
    .npt-out{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
    .npt-out b{color:#b8cfe4;font-weight:600}
    .npt-count{flex:0 0 auto;color:#6f7a85}
  `;
  document.head.appendChild(style);
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function getWidget(node, name) {
  return node.widgets?.find((w) => w.name === name);
}

/** Mirrors normalize_tabs() in prompt_tabs.py. */
function normalizeTabs(raw) {
  let data = raw;
  if (typeof raw === "string") {
    const stripped = raw.trim();
    if (!stripped) {
      data = null;
    } else {
      try {
        data = JSON.parse(stripped);
      } catch {
        // Keep unparseable text as the first prompt instead of dropping it.
        data = [{ name: "1", text: raw }];
      }
    }
  }
  if (data && typeof data === "object" && !Array.isArray(data)) data = [data];
  if (!Array.isArray(data)) data = [];

  const tabs = [];
  for (const item of data.slice(0, MAX_TABS)) {
    if (typeof item === "string") {
      tabs.push({ name: String(tabs.length + 1), text: item });
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const text = typeof item.text === "string"
      ? item.text
      : (item.text == null ? "" : String(item.text));
    const rawName = typeof item.name === "string" ? item.name.trim() : "";
    tabs.push({ name: rawName || String(tabs.length + 1), text });
  }
  if (!tabs.length) tabs.push({ name: "1", text: "" });
  return tabs;
}

function normalizeIndex(value, count) {
  const n = Number(value);
  const index = Number.isFinite(n) ? Math.trunc(n) : 0;
  return Math.max(0, Math.min(index, Math.max(0, count - 1)));
}

function nextTabName(tabs) {
  const used = new Set(tabs.map((t) => String(t.name || "").trim()));
  for (let n = 1; n <= MAX_TABS + 1; n++) {
    const candidate = String(n);
    if (!used.has(candidate)) return candidate;
  }
  return String(tabs.length + 1);
}

/** Height available to the DOM widget inside the node. */
function updateEditorHeight(node, root) {
  const trueWidth = Math.max(1, node.size?.[0] || DEFAULT_NODE_W);
  let widgetH = 0;
  for (const w of node.widgets || []) {
    if (w.name === DOM_WIDGET_NAME || HIDDEN_WIDGETS.has(w.name)) continue;
    let h = 20;
    try {
      const size = w.computeSize ? w.computeSize(trueWidth) : null;
      if (Array.isArray(size) && Number.isFinite(Number(size[1]))) h = Number(size[1]);
    } catch (_) { /* ignore broken widget */ }
    widgetH += Math.max(0, h) + 4;
  }
  const slotsH = Math.max(node.inputs?.length || 0, node.outputs?.length || 0) * NODE_SLOT_H;
  const chromeH = NODE_HEADER_H + slotsH + widgetH + NODE_PADDING_V;
  const h = Math.max(MIN_EDITOR_H, (node.size?.[1] || DEFAULT_NODE_H) - chromeH);
  if (root) root.style.height = `${h}px`;
  return h;
}

// ─── tab editor widget ───────────────────────────────────────────────────────

function createEditor(node) {
  injectStyles();

  let tabs = normalizeTabs(getWidget(node, TABS_WIDGET)?.value);
  let activeIndex = normalizeIndex(getWidget(node, ACTIVE_WIDGET)?.value, tabs.length);
  let renamingIndex = -1;

  // DOM structure
  const root = document.createElement("div");
  root.className = "npt-root";

  const bar = document.createElement("div");
  bar.className = "npt-bar";

  const tabStrip = document.createElement("div");
  tabStrip.className = "npt-tabs";
  tabStrip.setAttribute("role", "tablist");
  tabStrip.setAttribute("aria-label", "Prompt tabs");

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "npt-add";
  addBtn.textContent = "+";
  addBtn.title = "Add a new prompt tab";
  addBtn.setAttribute("aria-label", "Add a new prompt tab");

  bar.append(tabStrip, addBtn);

  const textarea = document.createElement("textarea");
  textarea.className = "npt-text";
  textarea.placeholder = "Write the prompt for this tab…";
  textarea.setAttribute("spellcheck", "false");
  textarea.setAttribute("autocomplete", "off");
  textarea.wrap = "soft";

  const foot = document.createElement("div");
  foot.className = "npt-foot";
  const outLabel = document.createElement("span");
  outLabel.className = "npt-out";
  const countLabel = document.createElement("span");
  countLabel.className = "npt-count";
  foot.append(outLabel, countLabel);

  root.append(bar, textarea, foot);

  // ── persistence ───────────────────────────────────────────────────────────
  const persist = () => {
    const tabsWidget = getWidget(node, TABS_WIDGET);
    const activeWidget = getWidget(node, ACTIVE_WIDGET);
    if (tabsWidget) tabsWidget.value = JSON.stringify(tabs);
    if (activeWidget) activeWidget.value = activeIndex;
    node.setDirtyCanvas?.(true, true);
  };

  // ── rendering ─────────────────────────────────────────────────────────────
  const updateFooter = () => {
    const tab = tabs[activeIndex] || tabs[0];
    const name = tab?.name || "1";
    const strong = document.createElement("b");
    strong.textContent = name;
    outLabel.replaceChildren(document.createTextNode("Output → "), strong);
    outLabel.title = `Active tab: ${name}`;
    const len = (tab?.text || "").length;
    countLabel.textContent = `${len} char${len === 1 ? "" : "s"}`;
  };

  const scrollActiveIntoView = () => {
    const el = tabStrip.children[activeIndex];
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const stripRect = tabStrip.getBoundingClientRect();
    if (!rect.width || !stripRect.width) return;
    if (rect.left < stripRect.left) tabStrip.scrollLeft -= (stripRect.left - rect.left);
    else if (rect.right > stripRect.right) tabStrip.scrollLeft += (rect.right - stripRect.right);
  };

  const updateTabStyles = () => {
    Array.from(tabStrip.children).forEach((el, i) => {
      const on = i === activeIndex;
      el.classList.toggle("active", on);
      el.setAttribute("aria-selected", on ? "true" : "false");
      el.tabIndex = on ? 0 : -1;
    });
    scrollActiveIntoView();
  };

  const updateTextarea = () => {
    const tab = tabs[activeIndex] || tabs[0];
    textarea.value = tab?.text ?? "";
    textarea.setAttribute("aria-label", `Prompt text for ${tab?.name || "tab"}`);
  };

  const selectTab = (index, { focusTab = false } = {}) => {
    activeIndex = normalizeIndex(index, tabs.length);
    persist();
    updateTabStyles();
    updateTextarea();
    updateFooter();
    if (focusTab) tabStrip.children[activeIndex]?.focus?.({ preventScroll: true });
  };

  const finishRename = (index, input, commit, refocus) => {
    if (renamingIndex !== index) return;
    const oldName = tabs[index]?.name || String(index + 1);
    let nextName = commit ? input.value.trim() : oldName;
    if (!nextName) nextName = oldName;
    if (nextName.length > MAX_NAME_LEN) nextName = nextName.slice(0, MAX_NAME_LEN);
    if (tabs[index]) tabs[index].name = nextName;
    renamingIndex = -1;
    if (commit && nextName !== oldName) persist();
    renderTabs();
    updateFooter();
    if (refocus) tabStrip.children[index]?.focus?.({ preventScroll: true });
  };

  const removeTab = (index) => {
    if (tabs.length <= 1 || index < 0 || index >= tabs.length) return;
    tabs.splice(index, 1);
    if (renamingIndex === index) renamingIndex = -1;
    else if (renamingIndex > index) renamingIndex -= 1;
    if (activeIndex > index) activeIndex -= 1;
    else if (activeIndex >= tabs.length) activeIndex = tabs.length - 1;
    persist();
    renderTabs();
    updateTextarea();
    updateFooter();
    tabStrip.children[activeIndex]?.focus?.({ preventScroll: true });
  };

  const addTab = () => {
    if (tabs.length >= MAX_TABS) return;
    tabs.push({ name: nextTabName(tabs), text: "" });
    activeIndex = tabs.length - 1;
    renamingIndex = -1;
    persist();
    renderTabs();
    updateTextarea();
    updateFooter();
    textarea.focus();
  };

  const startRename = (index) => {
    if (index < 0 || index >= tabs.length) return;
    renamingIndex = index;
    renderTabs();
  };

  const renderTabs = () => {
    tabStrip.replaceChildren();

    tabs.forEach((tab, index) => {
      const tabEl = document.createElement("div");
      tabEl.className = "npt-tab";
      tabEl.setAttribute("role", "tab");
      tabEl.title = `${tab.name} — click to switch, double-click to rename`;

      if (index === renamingIndex) {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "npt-rename";
        input.value = tab.name;
        input.maxLength = MAX_NAME_LEN;
        input.setAttribute("aria-label", "Tab name");
        input.style.width = `${Math.max(56, Math.min(140, tab.name.length * 7 + 22))}px`;

        const stop = (e) => e.stopPropagation();
        input.addEventListener("pointerdown", stop);
        input.addEventListener("mousedown", stop);
        input.addEventListener("click", stop);
        input.addEventListener("dblclick", stop);
        input.addEventListener("keydown", (e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            finishRename(index, input, true, true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            finishRename(index, input, false, true);
          }
        });
        // Defer blur so clicking another tab still registers before the strip
        // is re-rendered.
        input.addEventListener("blur", () => {
          setTimeout(() => finishRename(index, input, true, false), 0);
        });
        tabEl.appendChild(input);
      } else {
        const label = document.createElement("span");
        label.className = "npt-tab-label";
        label.textContent = tab.name;
        tabEl.appendChild(label);
      }

      if (tabs.length > 1) {
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "npt-x";
        closeBtn.textContent = "×";
        closeBtn.title = `Remove tab "${tab.name}"`;
        closeBtn.setAttribute("aria-label", `Remove tab ${tab.name}`);
        const stop = (e) => e.stopPropagation();
        closeBtn.addEventListener("pointerdown", stop);
        closeBtn.addEventListener("mousedown", stop);
        closeBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          removeTab(index);
        });
        tabEl.appendChild(closeBtn);
      }

      const stop = (e) => e.stopPropagation();
      tabEl.addEventListener("pointerdown", stop);
      tabEl.addEventListener("mousedown", stop);
      tabEl.addEventListener("click", (e) => {
        if (index === renamingIndex) return;
        selectTab(index);
      });
      tabEl.addEventListener("dblclick", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (renamingIndex === index) return;
        startRename(index);
      });
      tabEl.addEventListener("keydown", (e) => {
        if (index === renamingIndex) return;
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          e.stopPropagation();
          const delta = e.key === "ArrowRight" ? 1 : -1;
          const next = (index + delta + tabs.length) % tabs.length;
          selectTab(next, { focusTab: true });
        } else if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          e.stopPropagation();
          selectTab(e.key === "Home" ? 0 : tabs.length - 1, { focusTab: true });
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          selectTab(index);
        } else if (e.key === "F2") {
          e.preventDefault();
          e.stopPropagation();
          startRename(index);
        }
      });

      tabStrip.appendChild(tabEl);
    });

    addBtn.disabled = tabs.length >= MAX_TABS;
    addBtn.title = addBtn.disabled
      ? `Maximum of ${MAX_TABS} prompt tabs reached`
      : "Add a new prompt tab";

    updateTabStyles();

    if (renamingIndex >= 0 && renamingIndex < tabs.length) {
      const input = tabStrip.children[renamingIndex]?.querySelector(".npt-rename");
      if (input) {
        input.focus();
        input.select();
      }
    }
  };

  // ── events ────────────────────────────────────────────────────────────────
  addBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  addBtn.addEventListener("mousedown", (e) => e.stopPropagation());
  addBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    addTab();
  });

  textarea.addEventListener("pointerdown", (e) => e.stopPropagation());
  textarea.addEventListener("mousedown", (e) => e.stopPropagation());
  textarea.addEventListener("input", () => {
    const tab = tabs[activeIndex];
    if (!tab) return;
    tab.text = textarea.value;
    persist();
    updateFooter();
  });

  // Scrolling inside the editor must not zoom/pan the ComfyUI canvas.
  root.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });

  // Re-read the persisted widget values (e.g. after loading a workflow).
  const syncFromWidgets = ({ writeBack = false } = {}) => {
    tabs = normalizeTabs(getWidget(node, TABS_WIDGET)?.value);
    activeIndex = normalizeIndex(getWidget(node, ACTIVE_WIDGET)?.value, tabs.length);
    renamingIndex = -1;
    if (writeBack) persist();
    renderTabs();
    updateTextarea();
    updateFooter();
  };

  root._nptSync = syncFromWidgets;

  renderTabs();
  updateTextarea();
  updateFooter();
  return root;
}

// ─── extension registration ──────────────────────────────────────────────────

app.registerExtension({
  name: "NeoPromptTabs",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_TYPE) return;

    nodeType.canvasOnly = true; // classic canvas rendering, matching the other neo nodes

    const origOnCreated = nodeType.prototype.onNodeCreated;
    const origOnConfigure = nodeType.prototype.onConfigure;

    nodeType.prototype.onNodeCreated = function () {
      origOnCreated?.apply(this, arguments);

      const node = this;
      injectStyles();

      if (!node.size || node.size[0] < 300) node.setSize([DEFAULT_NODE_W, DEFAULT_NODE_H]);

      // Keep the node freely resizable down to a sensible minimum.
      node.computeSize = function () {
        return [MIN_NODE_W, MIN_NODE_H];
      };

      const root = createEditor(node);
      const domWidget = node.addDOMWidget(DOM_WIDGET_NAME, "NeoPromptTabsWidget", root, {
        serialize: false,
        hideOnZoom: false,
        getValue() { return ""; },
        setValue() {},
        computeSize(width) {
          const trueWidth = node.size?.[0] || DEFAULT_NODE_W;
          const h = updateEditorHeight(node, root);
          return [trueWidth, h];
        },
      });
      node._nptDomWidget = domWidget;

      const hideInternalWidgets = () => {
        for (const name of HIDDEN_WIDGETS) {
          const widget = getWidget(node, name);
          if (!widget) continue;
          // Do NOT set type = "converted-widget": LiteGraph drops those from
          // widgets_values, which would erase/shift persisted tab data.
          widget.computeSize = () => [0, -4];
          widget.draw = function () {};
          if (widget.inputEl) {
            widget.inputEl.style.display = "none";
            widget.inputEl.type = "hidden";
          }
          if (widget.element) widget.element.style.display = "none";
        }
        node.setDirtyCanvas?.(true, true);
      };

      hideInternalWidgets();
      setTimeout(hideInternalWidgets, 0);

      const origOnResize = node.onResize;
      node.onResize = function () {
        origOnResize?.apply(this, arguments);
        requestAnimationFrame(() => {
          updateEditorHeight(node, root);
          node._nptDomWidget?.computeSize?.(node.size?.[0]);
          node.setDirtyCanvas?.(true, true);
        });
      };

      updateEditorHeight(node, root);
    };

    // Restore tabs + active selection after a workflow is loaded / pasted.
    nodeType.prototype.onConfigure = function (info) {
      origOnConfigure?.call(this, info);
      const sync = (writeBack = false) =>
        this._nptDomWidget?.element?._nptSync?.({ writeBack });
      sync(false);
      // Normalise persisted data once all widgets_values are guaranteed loaded
      // (clamps a stale active_tab, repairs missing fields, etc.).
      setTimeout(() => sync(true), 0);
    };
  },
});
