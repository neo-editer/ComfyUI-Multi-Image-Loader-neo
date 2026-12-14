/**
 * neo - Load Video (Upload) — frontend extension
 *
 * Replaces the hidden `video` string widget with a compact picker:
 *   [ video dropdown ][⟳]  [⬆ Upload video]
 *   ┌ info panel ───────────────────────────────┐
 *   │ duration · chunks · selected part · cap... │
 *   └───────────────────────────────────────────┘
 *
 * The info panel is computed live from `chunk_length` / `chunk` / `force_fps` /
 * `max_seconds` (using /neo_video/info for the source duration) and refreshed
 * after each run from the node's execution payload.
 */

import { app } from "../../scripts/app.js";

const NODE_TYPE = "NeoLoadVideoUpload";
const UPLOAD_URL = "/multi_image_loader/upload";
const LIST_URL = "/neo_video/list";
const INFO_URL = "/neo_video/info";
const PREVIEW_URL = "/neo_video/preview";
const THUMB_URL = "/multi_image_loader/media_thumb";
const PREVIEW_MAX_SECONDS = 30;
const VIDEO_EXTS = [
  ".mp4", ".webm", ".mkv", ".mov", ".avi", ".m4v",
  ".mpg", ".mpeg", ".wmv", ".flv", ".ts", ".mts", ".3gp",
];

function isVideoName(name) {
  const lower = String(name || "").toLowerCase();
  return VIDEO_EXTS.some((ext) => lower.endsWith(ext));
}

function fmt(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : "—";
}

function injectStyles() {
  if (document.getElementById("nlv-style")) return;
  const style = document.createElement("style");
  style.id = "nlv-style";
  style.textContent = `
    .nlv-root{display:flex;flex-direction:column;gap:6px;padding:4px 2px;box-sizing:border-box;
      font:11px/1.35 system-ui,-apple-system,sans-serif;color:#d8d8d8;user-select:none}
    .nlv-row{display:flex;gap:4px;align-items:center}
    .nlv-select{flex:1 1 auto;min-width:0;background:#2c2c2c;color:#e2e2e2;border:1px solid #4a4a4a;
      border-radius:4px;padding:3px 4px;font-size:11px;outline:none}
    .nlv-select:focus{border-color:#6b8fb5}
    .nlv-label{flex:0 0 auto;color:#8f9aa5;font-size:10.5px}
    .nlv-part{flex:1 1 auto;min-width:0;background:#2c2c2c;color:#d5d5d5;border:1px solid #444;
      border-radius:4px;padding:2px 4px;font-size:10.5px;outline:none}
    .nlv-part:focus{border-color:#6b8fb5}
    .nlv-hint{font-size:10px;color:#6f7a85;text-align:center;line-height:1.2}
    .nlv-root.nlv-drop{outline:2px dashed #4a9eff;outline-offset:-2px;border-radius:6px}
    .nlv-btn{flex:0 0 auto;background:#333;color:#c9c9c9;border:1px solid #4a4a4a;border-radius:4px;
      padding:3px 8px;font-size:11px;cursor:pointer;white-space:nowrap}
    .nlv-btn:hover:not(:disabled){background:#414141;color:#fff}
    .nlv-btn:disabled{opacity:.4;cursor:default}
    .nlv-btn.up{background:#2d4a6b;border-color:#4a7ba8;color:#dce9f7}
    .nlv-btn.up:hover:not(:disabled){background:#37608a;color:#fff}
    .nlv-status{font-size:10px;color:#8a8a8a;min-height:12px}
    .nlv-status.err{color:#e08a8a}
    .nlv-prog{display:none;height:4px;background:#262626;border-radius:2px;overflow:hidden}
    .nlv-prog.on{display:block}
    .nlv-prog>i{display:block;height:100%;width:0;
      background:linear-gradient(90deg,#4a7ba8,#7fb2e0);transition:width .12s linear}
    .nlv-prog.done>i{width:100%!important;background:#4a7ba8;
      animation:nlv-pulse 1s ease-in-out infinite}
    @keyframes nlv-pulse{50%{opacity:.35}}
    .nlv-info{background:#242424;border:1px solid #3a3a3a;border-radius:5px;padding:5px 7px;
      display:flex;flex-direction:column;gap:2px;font:11px/1.35 system-ui,-apple-system,sans-serif;
      color:#b9c9d8;max-height:160px;overflow:auto;min-height:54px}
    .nlv-info-row{display:flex;justify-content:space-between;gap:8px;align-items:baseline}
    .nlv-info-label{flex:0 0 auto;color:#8fa0b0;white-space:nowrap}
    .nlv-info-value{flex:1 1 auto;text-align:right;color:#d6e2ec;overflow:hidden;
      text-overflow:ellipsis;white-space:nowrap}
    .nlv-info-value.warn{color:#e0c080}
    .nlv-info-value.ok{color:#8fd18f}
    .nlv-info-empty{color:#7d8b99;font-size:11px;text-align:center;padding:8px 4px}
    .nlv-preview{width:100%;height:160px;background:#000;border:1px solid #3a3a3a;
      border-radius:5px;object-fit:contain;display:block}
    .nlv-info .ok{color:#8fd18f}
    .nlv-info .warn{color:#e0c080}
    .nlv-info .dim{color:#7d8b99}
  `;
  document.head.appendChild(style);
}

function getWidget(node, name) {
  return node.widgets?.find((w) => w.name === name);
}

function numberValue(node, name, fallback = 0) {
  const n = Number(getWidget(node, name)?.value);
  return Number.isFinite(n) ? n : fallback;
}

async function fetchVideos(node) {
  const custom = getWidget(node, "custom_path")?.value ?? "";
  const url = `${LIST_URL}?custom_path=${encodeURIComponent(custom)}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`list failed: ${resp.status}`);
  const json = await resp.json();
  return Array.isArray(json.videos) ? json.videos.filter((v) => typeof v === "string") : [];
}

/** POST a FormData with upload progress (fetch can't report it). */
function uploadWithProgress(form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", UPLOAD_URL);
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    });
    xhr.addEventListener("load", () => {
      let json = {};
      try {
        json = JSON.parse(xhr.responseText || "{}");
      } catch {
        reject(new Error(`bad response (HTTP ${xhr.status})`));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(json.error || `HTTP ${xhr.status}`));
        return;
      }
      onProgress(1);
      resolve(json);
    });
    xhr.addEventListener("error", () => reject(new Error("network error")));
    xhr.addEventListener("abort", () => reject(new Error("upload cancelled")));
    xhr.send(form);
  });
}

async function fetchInfo(node, video) {
  if (!video) return null;
  const custom = getWidget(node, "custom_path")?.value ?? "";
  const url = `${INFO_URL}?video=${encodeURIComponent(video)}&custom_path=${encodeURIComponent(custom)}`;
  const resp = await fetch(url);
  if (!resp.ok) return null;
  return await resp.json();
}

/** Same arithmetic as build_split_plan() in video_loader.py. */
function computePlan(duration, chunkLength, chunk) {
  const D = Math.max(0, Number(duration) || 0);
  const L = Math.max(0.01, Number(chunkLength) || 0.01);
  const plan = {
    duration: D, chunkLength: L, total: 0, chunk: Number(chunk) || 1,
    start: 0, end: D, chunkDuration: D, last: 0, remaining: 0, whole: Number(chunk) === -1,
  };
  if (D <= 0) {
    if (!plan.whole) {
      plan.start = 0;
      plan.end = L;
      plan.chunkDuration = L;
    }
    return plan;
  }

  let total = Math.max(1, Math.ceil(D / L - 1e-9));
  let last = D - (total - 1) * L;
  if (last <= 1e-6 && total > 1) {
    total -= 1;
    last = L;
  }
  plan.total = total;
  plan.last = last;

  if (plan.whole) {
    plan.start = 0;
    plan.end = D;
    plan.chunkDuration = D;
    plan.remaining = 0;
    return plan;
  }

  const index = Math.min(Math.max(plan.chunk - 1, 0), total - 1);
  plan.chunk = index + 1;
  plan.start = index * L;
  plan.end = Math.min(plan.start + L, D);
  plan.chunkDuration = Math.max(0, plan.end - plan.start);
  plan.remaining = Math.max(0, D - plan.end);
  return plan;
}

/** Same arithmetic as build_range_plan() in video_loader.py. */
function computeRangePlan(duration, rangeStart, rangeEnd) {
  const D = Math.max(0, Number(duration) || 0);
  let start = Math.max(0, Number(rangeStart) || 0);
  let end = Number(rangeEnd) || 0;

  const plan = {
    duration: D, chunkLength: 0, total: 0, chunk: -1,
    start: 0, end: D, chunkDuration: D, last: 0, remaining: 0, whole: false,
  };

  if (D <= 0) {
    const seg = end > start ? end - start : 10;
    plan.start = start;
    plan.end = start + Math.max(0.01, seg);
    plan.chunkDuration = Math.max(0.01, seg);
    return plan;
  }

  start = Math.min(start, D);
  end = end <= 0 ? D : Math.min(Math.max(end, 0), D);
  if (end < start) [start, end] = [end, start];

  plan.start = start;
  plan.end = end;
  plan.chunkDuration = Math.max(0, end - start);
  plan.remaining = Math.max(0, D - end);
  plan.whole = start <= 1e-9 && end >= D - 1e-9;
  return plan;
}

/**
 * Resolve the active selection. `chunk` and `range` are mutually exclusive:
 * range mode ignores chunk_length/chunk, chunk mode ignores range_start/end.
 */
function getSelectionPlan(node, duration) {
  const mode = String(getWidget(node, "selection_mode")?.value || "chunk").toLowerCase();
  if (mode === "range") {
    return {
      mode: "range",
      plan: computeRangePlan(
        duration,
        numberValue(node, "range_start", 0),
        numberValue(node, "range_end", 0)
      ),
    };
  }
  return {
    mode: "chunk",
    plan: computePlan(
      duration,
      numberValue(node, "chunk_length", 10),
      Math.trunc(numberValue(node, "chunk", 1))
    ),
  };
}

/** Rebuild the Part dropdown from a plan (or a payload-shaped plan). */
function populatePartSelect(node, plan) {
  const select = node._nlvChunkSelect;
  const chunkWidget = getWidget(node, "chunk");
  if (!select) return;

  const total = Math.max(0, Number(plan.total) || 0);
  const chunkLength = Number(plan.chunkLength) || 0;
  const duration = Number(plan.duration) || 0;

  select.innerHTML = "";
  const addOption = (value, label) => {
    const opt = document.createElement("option");
    opt.value = String(value);
    opt.textContent = label;
    select.appendChild(opt);
  };

  addOption("-1", `Whole video (${fmt(duration)}s)`);

  const MAX_OPTIONS = 500;
  const shown = Math.min(total, MAX_OPTIONS);
  for (let i = 1; i <= shown; i += 1) {
    const start = (i - 1) * chunkLength;
    const end = Math.min(start + chunkLength, duration);
    const dur = Math.max(0, end - start);
    const short = i === total && Math.abs(dur - chunkLength) > 1e-6 ? " · last" : "";
    addOption(i, `${i}/${total} · ${fmt(start)}–${fmt(end)}s (${fmt(dur)}s)${short}`);
  }
  if (total > MAX_OPTIONS) {
    addOption(String(total), `… ${total}/${total} · too many parts to list`);
  }

  // Keep the visible number widget and the dropdown agreeing (backend clamps too).
  let selected = plan.whole ? -1 : Number(plan.chunk || 1);
  if (!plan.whole && total > 0) selected = Math.min(Math.max(selected, 1), total);
  if (chunkWidget && Number(chunkWidget.value) !== selected) {
    chunkWidget.value = selected;
  }
  const value = String(selected);
  if (!Array.from(select.options).some((o) => o.value === value)) {
    // Selected part lies beyond the rendered window — keep it visible/selectable.
    addOption(value, `${selected}/${total || "?"} · current selection`);
  }
  select.value = value;
}

function renderInfoRows(panel, rows, emptyText) {
  panel.innerHTML = "";
  if (!rows || !rows.length) {
    const empty = document.createElement("div");
    empty.className = "nlv-info-empty";
    empty.textContent = emptyText || "No info";
    panel.appendChild(empty);
    return;
  }
  for (const row of rows) {
    if (!row) continue;
    const [label, value, cls] = row;
    if (value === null || value === undefined || value === "") continue;

    const line = document.createElement("div");
    line.className = "nlv-info-row";

    const nameEl = document.createElement("span");
    nameEl.className = "nlv-info-label";
    nameEl.textContent = label;

    const valueEl = document.createElement("span");
    valueEl.className = "nlv-info-value" + (cls ? ` ${cls}` : "");
    valueEl.textContent = String(value);
    valueEl.title = String(value);

    line.append(nameEl, valueEl);
    panel.appendChild(line);
  }
}

function renderFromProbe(panel, node, probe) {
  if (!panel) return;
  if (!probe || probe.error) {
    if (node?._nlvChunkSelect) node._nlvChunkSelect.innerHTML = "";
    renderInfoRows(panel, [], "No video selected — upload or pick one above.");
    return;
  }

  const D = Number(probe.duration) || 0;
  const srcFps = Number(probe.fps) || 0;
  const L = numberValue(node, "chunk_length", 10);
  const forceFps = numberValue(node, "force_fps", 0);
  const cap = numberValue(node, "max_seconds", 0);

  const { mode, plan } = getSelectionPlan(node, D);
  if (mode === "chunk") {
    populatePartSelect(node, plan);
  } else if (node._nlvChunkSelect) {
    node._nlvChunkSelect.innerHTML = "";
  }

  const effectiveFps = forceFps > 0 ? forceFps : srcFps;
  const loaded = cap > 0 ? Math.min(plan.chunkDuration, cap) : plan.chunkDuration;
  const frameEstimate = effectiveFps > 0 ? Math.ceil(loaded * effectiveFps) : 0;
  const capped = cap > 0 && cap < plan.chunkDuration;

  const rows = [
    ["Video", probe.name || probe.video || "(video)"],
    ["Duration", `${fmt(D)}s`],
    ["Source FPS", fmt(srcFps)],
  ];
  if (probe.width && probe.height) {
    rows.push(["Resolution", `${probe.width}×${probe.height}`]);
  }
  rows.push(["Mode", mode]);

  if (mode === "range") {
    rows.push([
      "Selected range",
      plan.whole
        ? `Whole video (${fmt(D)}s)`
        : `${fmt(plan.start)}s–${fmt(plan.end)}s (${fmt(plan.chunkDuration)}s)`,
      "ok",
    ]);
    if (!plan.whole) rows.push(["Remaining", `${fmt(plan.remaining)}s`]);
    if (plan.chunkDuration <= 0) rows.push(["Note", "Empty range", "warn"]);
  } else {
    rows.push(["Chunks", String(plan.total)]);
    rows.push(["Chunk length", `${fmt(L)}s`]);
    rows.push([
      "Last chunk length",
      `${fmt(plan.last)}s`,
      Math.abs(plan.last - L) > 1e-6 ? "warn" : "",
    ]);
    if (plan.whole) {
      rows.push(["Selected", `Whole video (${fmt(D)}s)`, "ok"]);
    } else {
      rows.push(["Selected", `Part ${plan.chunk}/${plan.total}`, "ok"]);
      rows.push([
        "Selected range",
        `${fmt(plan.start)}s–${fmt(plan.end)}s (${fmt(plan.chunkDuration)}s)`,
      ]);
      rows.push(["Remaining", `${fmt(plan.remaining)}s`]);
    }
  }

  rows.push([
    "Output FPS",
    forceFps > 0 ? `${fmt(srcFps)} → ${fmt(forceFps)}` : fmt(srcFps),
  ]);
  rows.push([
    "Cap",
    cap > 0 ? `${fmt(cap)}s${capped ? ` (trims to ${fmt(loaded)}s)` : ""}` : "Disabled (0)",
    capped ? "warn" : "",
  ]);
  if (frameEstimate > 0) rows.push(["Frames", `~${frameEstimate}`]);
  rows.push([
    "Audio",
    probe.has_audio
      ? `${probe.audio_rate || "?"} Hz · ${probe.audio_channels || "?"} ch`
      : "None (silent track)",
    probe.has_audio ? "" : "warn",
  ]);
  rows.push([
    "Preview",
    loaded > PREVIEW_MAX_SECONDS ? `First ${PREVIEW_MAX_SECONDS}s` : "Full selection",
  ]);
  if (D <= 0) rows.push(["Note", "Duration unknown", "warn"]);

  renderInfoRows(panel, rows);
}

function renderFromPayload(node, panel, payload) {
  if (!panel || !payload) return;

  // Keep the dropdown aligned with what actually ran (backend may have clamped).
  const mode = payload.selection_mode || "chunk";
  if (mode === "chunk") {
    if (payload.total_chunks > 0 || payload.whole_video) {
      populatePartSelect(node, {
        duration: payload.duration,
        chunkLength: payload.chunk_length,
        total: payload.total_chunks,
        chunk: payload.chunk,
        whole: payload.whole_video,
      });
    }
  } else if (node._nlvChunkSelect) {
    node._nlvChunkSelect.innerHTML = "";
  }
  // Preview exactly the window that was decoded (cap included).
  node._nlvUpdatePreview?.({
    start: payload.start,
    duration: payload.loaded_duration,
  });

  const capped =
    payload.max_seconds > 0 && payload.max_seconds < payload.chunk_duration;

  const rows = [
    ["Video", payload.video || "(video)"],
    ["Duration", `${fmt(payload.duration)}s`],
    ["Source FPS", fmt(payload.source_fps)],
  ];
  if (payload.width && payload.height) {
    rows.push(["Resolution", `${payload.width}×${payload.height}`]);
  }
  rows.push(["Mode", mode]);

  if (mode === "range") {
    rows.push([
      "Selected range",
      payload.whole_video
        ? `Whole video (${fmt(payload.duration)}s)`
        : `${fmt(payload.start)}s–${fmt(payload.end)}s (${fmt(payload.chunk_duration)}s)`,
      "ok",
    ]);
    if (!payload.whole_video) {
      rows.push(["Remaining", `${fmt(payload.remaining)}s`]);
    }
  } else {
    rows.push(["Chunks", String(payload.total_chunks || 0)]);
    rows.push(["Chunk length", `${fmt(payload.chunk_length)}s`]);
    rows.push([
      "Last chunk length",
      `${fmt(payload.last_chunk_duration)}s`,
      Math.abs(payload.last_chunk_duration - payload.chunk_length) > 1e-6 ? "warn" : "",
    ]);
    if (payload.whole_video) {
      rows.push(["Selected", `Whole video (${fmt(payload.duration)}s)`, "ok"]);
    } else if (payload.total_chunks > 0) {
      rows.push(["Selected", `Part ${payload.chunk}/${payload.total_chunks}`, "ok"]);
      rows.push([
        "Selected range",
        `${fmt(payload.start)}s–${fmt(payload.end)}s (${fmt(payload.chunk_duration)}s)`,
      ]);
      rows.push(["Remaining", `${fmt(payload.remaining)}s`]);
    }
  }

  rows.push([
    "Output FPS",
    payload.effective_fps > 0 ? fmt(payload.effective_fps) : "—",
  ]);
  rows.push([
    "Loaded",
    `${payload.frame_count} frames · ${fmt(payload.loaded_duration)}s`,
  ]);
  rows.push([
    "Cap",
    payload.max_seconds > 0
      ? `${fmt(payload.max_seconds)}s${capped ? ` (trims to ${fmt(payload.loaded_duration)}s)` : ""}`
      : "Disabled (0)",
    capped ? "warn" : "",
  ]);

  if (payload.has_audio && !payload.audio_silent) {
    rows.push([
      "Audio",
      `${payload.audio_rate || "?"} Hz · ${payload.audio_channels || "?"} ch`,
    ]);
  } else if (payload.has_audio) {
    rows.push(["Audio", "Extraction failed (silent)", "warn"]);
  } else {
    rows.push(["Audio", "None (silent track)", "warn"]);
  }

  rows.push([
    "Preview",
    payload.loaded_duration > PREVIEW_MAX_SECONDS
      ? `First ${PREVIEW_MAX_SECONDS}s`
      : "Full selection",
  ]);
  if (payload.warning) rows.push(["Note", payload.warning, "warn"]);

  renderInfoRows(panel, rows);
}

app.registerExtension({
  name: "NeoLoadVideoUpload",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_TYPE) return;

    // Match the rest of this extension pack (classic canvas rendering).
    nodeType.canvasOnly = true;

    const origOnCreated = nodeType.prototype.onNodeCreated;
    const origOnConfigure = nodeType.prototype.onConfigure;

    nodeType.prototype.onNodeCreated = function () {
      origOnCreated?.apply(this, arguments);
      injectStyles();

      const node = this;
      if (!node.size || node.size[0] < 300) node.setSize([380, 730]);

      const videoWidget = getWidget(node, "video");

      // ── UI ────────────────────────────────────────────────────────────────
      const root = document.createElement("div");
      root.className = "nlv-root";

      const pickRow = document.createElement("div");
      pickRow.className = "nlv-row";

      const select = document.createElement("select");
      select.className = "nlv-select";
      select.title = "Video in ComfyUI/input (or custom_path)";

      const refreshBtn = document.createElement("button");
      refreshBtn.className = "nlv-btn";
      refreshBtn.textContent = "⟳";
      refreshBtn.title = "Rescan the video folder";

      const uploadBtn = document.createElement("button");
      uploadBtn.className = "nlv-btn up";
      uploadBtn.textContent = "⬆ Upload video";

      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = "video/*," + VIDEO_EXTS.join(",");
      fileInput.style.display = "none";

      const status = document.createElement("div");
      status.className = "nlv-status";

      const prog = document.createElement("div");
      prog.className = "nlv-prog";
      prog.title = "Upload progress";
      const progFill = document.createElement("i");
      prog.appendChild(progFill);

      const info = document.createElement("div");
      info.className = "nlv-info";
      info.innerHTML = `<span class="dim">No video selected — upload or pick one above.</span>`;

      const preview = document.createElement("video");
      preview.className = "nlv-preview";
      preview.controls = true;
      preview.preload = "none";
      preview.playsInline = true;
      preview.title = "Preview of the selected part";

      const partRow = document.createElement("div");
      partRow.className = "nlv-row";
      const partLabel = document.createElement("span");
      partLabel.className = "nlv-label";
      partLabel.textContent = "Part";
      const chunkSelect = document.createElement("select");
      chunkSelect.className = "nlv-part";
      chunkSelect.title = "Pick the chunk to load (mirrors the chunk number field)";
      partRow.append(partLabel, chunkSelect);

      const hint = document.createElement("div");
      hint.className = "nlv-hint";
      hint.textContent = "Drop a video anywhere on this node";

      pickRow.append(select, refreshBtn, uploadBtn);
      root.append(pickRow, partRow, prog, preview, hint, status, info);
      root.append(fileInput);
      root.title = "Drop a video anywhere on this node to upload it";

      node._nlvSelect = select;
      node._nlvInfo = info;
      node._nlvChunkSelect = chunkSelect;
      node._nlvStatus = status;
      node._nlvPreview = preview;
      node._nlvPartRow = partRow;
      node._nlvRoot = root;

      node.addDOMWidget("nlv_picker", "NeoVideoPicker", root, {
        serialize: false,
        hideOnZoom: false,
        getValue() { return ""; },
        setValue() {},
        computeSize(width) {
          return [width || node.size?.[0] || 380, 415];
        },
      });

      // Show/hide a native widget without shifting widgets_values (never set
      // w.type = "converted-widget").  Originals are kept for restoring.
      const setWidgetVisible = (name, visible) => {
        const widget = getWidget(node, name);
        if (!widget) return;
        if (!widget._nlvOrig) {
          widget._nlvOrig = {
            computeSize: widget.computeSize,
            draw: widget.draw,
            ownComputeSize: Object.prototype.hasOwnProperty.call(widget, "computeSize"),
            ownDraw: Object.prototype.hasOwnProperty.call(widget, "draw"),
            elementDisplay: widget.element?.style?.display ?? "",
            inputDisplay: widget.inputEl?.style?.display ?? "",
            inputType: widget.inputEl?.type ?? null,
          };
        }
        if (visible) {
          if (widget._nlvOrig.ownComputeSize) widget.computeSize = widget._nlvOrig.computeSize;
          else delete widget.computeSize;
          if (widget._nlvOrig.ownDraw) widget.draw = widget._nlvOrig.draw;
          else delete widget.draw;
          if (widget.element) widget.element.style.display = widget._nlvOrig.elementDisplay;
          if (widget.inputEl) {
            widget.inputEl.style.display = widget._nlvOrig.inputDisplay;
            if (widget._nlvOrig.inputType) widget.inputEl.type = widget._nlvOrig.inputType;
          }
        } else {
          widget.computeSize = () => [0, -4];
          widget.draw = function () {};
          if (widget.element) widget.element.style.display = "none";
          if (widget.inputEl) {
            widget.inputEl.style.display = "none";
            widget.inputEl.type = "hidden";
          }
        }
      };

      // chunk and range are mutually exclusive; hide the inactive controls.
      const syncMode = () => {
        const mode = String(getWidget(node, "selection_mode")?.value || "chunk").toLowerCase();
        setWidgetVisible("chunk_length", mode === "chunk");
        setWidgetVisible("range_start", mode === "range");
        setWidgetVisible("range_end", mode === "range");
        if (node._nlvPartRow) {
          node._nlvPartRow.style.display = mode === "chunk" ? "" : "none";
        }
        if (mode !== "chunk" && node._nlvChunkSelect) {
          node._nlvChunkSelect.innerHTML = "";
        }
        node.setDirtyCanvas(true, true);
      };

      // The raw video field and the numeric chunk field are driven by the UI.
      setTimeout(() => {
        setWidgetVisible("video", false);
        setWidgetVisible("chunk", false);
        syncMode();
      }, 0);

      // ── state / helpers ───────────────────────────────────────────────────
      let currentProbe = null;
      let infoTimer = null;

      const setStatus = (text, isError = false) => {
        status.textContent = text || "";
        status.className = "nlv-status" + (isError ? " err" : "");
      };

      const syncSelectValue = () => {
        const value = videoWidget?.value || "";
        if (value && !Array.from(select.options).some((o) => o.value === value)) {
          const opt = document.createElement("option");
          opt.value = value;
          opt.textContent = value;
          select.appendChild(opt);
        }
        select.value = value;
      };

      const refreshList = async (preferred) => {
        try {
          const videos = await fetchVideos(node);
          const current = preferred ?? videoWidget?.value ?? "";
          select.innerHTML = "";
          if (!videos.length) {
            const opt = document.createElement("option");
            opt.value = "";
            opt.textContent = "(no videos — upload one)";
            select.appendChild(opt);
          } else {
            for (const name of videos) {
              const opt = document.createElement("option");
              opt.value = name;
              opt.textContent = name;
              select.appendChild(opt);
            }
          }
          if (current && !videos.includes(current)) {
            const opt = document.createElement("option");
            opt.value = current;
            opt.textContent = current;
            select.appendChild(opt);
          }
          select.value = current;
        } catch (err) {
          setStatus(`Could not list videos: ${err.message}`, true);
        }
      };

      const refreshInfo = async () => {
        const video = videoWidget?.value || "";
        if (!video) {
          currentProbe = null;
          renderFromProbe(info, node, null);
          updatePreview();
          return;
        }
        try {
          const probe = await fetchInfo(node, video);
          currentProbe = probe;
          if (!probe || probe.error) {
            setStatus(probe?.error || "Could not read video info", true);
            renderFromProbe(info, node, null);
            clearPreview();
            return;
          }
          setStatus("");
          renderFromProbe(info, node, probe);
          updatePreview();
        } catch (err) {
          setStatus(`Could not read video info: ${err.message}`, true);
        }
      };

      const scheduleInfo = () => {
        clearTimeout(infoTimer);
        infoTimer = setTimeout(refreshInfo, 120);
      };

      const clearPreview = () => {
        preview.removeAttribute("src");
        preview.removeAttribute("poster");
        preview.dataset.key = "";
        try { preview.load(); } catch (_) { /* ignore */ }
      };

      /**
       * Build the preview for the selected window.  The server transcodes it
       * (cached) to a small H.264/AAC MP4, so containers/codecs the browser
       * can't play still get a working preview.
       */
      const updatePreview = (explicit) => {
        const video = videoWidget?.value || "";
        if (!video) {
          clearPreview();
          return;
        }

        const customPath = getWidget(node, "custom_path")?.value || "";
        let start = 0;
        let duration = 0;

        if (explicit) {
          start = Number(explicit.start) || 0;
          duration = Number(explicit.duration) || 0;
        } else if (currentProbe && !currentProbe.error) {
          const { plan } = getSelectionPlan(node, currentProbe.duration);
          const cap = numberValue(node, "max_seconds", 0);
          start = plan.start;
          duration = cap > 0 ? Math.min(plan.chunkDuration, cap) : plan.chunkDuration;
        } else {
          return; // wait for the probe result
        }

        if (duration <= 0) duration = PREVIEW_MAX_SECONDS;
        const shown = Math.min(duration, PREVIEW_MAX_SECONDS);

        // Poster: a frame at the start of the selected window.
        const posterParams = new URLSearchParams({
          filename: video,
          custom_path: customPath,
          time: Math.max(0, start).toFixed(3),
          max: "640",
        });
        if (currentProbe?.mtime) posterParams.set("ver", String(currentProbe.mtime));
        preview.poster = `${THUMB_URL}?${posterParams.toString()}`;

        const query = new URLSearchParams({
          video,
          custom_path: customPath,
          start: Math.max(0, start).toFixed(3),
          duration: shown.toFixed(3),
        });
        if (currentProbe?.mtime) query.set("v", String(currentProbe.mtime));
        const url = `${PREVIEW_URL}?${query.toString()}`;
        if (preview.dataset.key !== url) {
          preview.dataset.key = url;
          preview.src = url;
        }
      };

      preview.addEventListener("loadstart", () => setStatus("Loading preview…"));
      preview.addEventListener("playing", () => setStatus(""));
      preview.addEventListener("error", () => {
        if (preview.getAttribute("src")) {
          setStatus("Preview unavailable for this file/codec.", true);
        }
      });

      // ── events ────────────────────────────────────────────────────────────
      select.addEventListener("change", () => {
        if (videoWidget) videoWidget.value = select.value;
        node.setDirtyCanvas(true, true);
        scheduleInfo();
      });

      chunkSelect.addEventListener("change", () => {
        const value = Number(chunkSelect.value);
        const chunkWidget = getWidget(node, "chunk");
        if (chunkWidget) chunkWidget.value = value;
        node.setDirtyCanvas(true, true);
        scheduleInfo();
      });

      refreshBtn.addEventListener("click", async () => {
        setStatus("Scanning…");
        await refreshList();
        setStatus("");
        scheduleInfo();
      });

      uploadBtn.addEventListener("click", () => fileInput.click());

      const uploadVideoFiles = async (files) => {
        if (!files?.length) return;
        uploadBtn.disabled = true;
        setStatus(`Uploading ${files.length} file(s)…`);
        prog.classList.add("on");
        prog.classList.remove("done");
        progFill.style.width = "0%";
        try {
          const form = new FormData();
          for (const file of files) form.append("images", file, file.name);
          const json = await uploadWithProgress(form, (frac) => {
            const pct = Math.round(frac * 100);
            progFill.style.width = `${pct}%`;
            // 100% = bytes sent; the server is still saving the file.
            if (pct >= 100) prog.classList.add("done");
            setStatus(`Uploading ${files.length} file(s)… ${pct}%`);
          });
          if (!json.success) throw new Error(json.error || "upload failed");

          const uploaded = (json.files || []).filter((name) => isVideoName(name));
          const chosen = uploaded[0] || (json.files || [])[0] || "";
          if (!chosen) throw new Error("server returned no filename");

          if (videoWidget) videoWidget.value = chosen;
          await refreshList(chosen);
          setStatus(`Uploaded: ${chosen}`);
          node.setDirtyCanvas(true, true);
          scheduleInfo();
        } catch (err) {
          setStatus(`Upload failed: ${err.message}`, true);
        } finally {
          uploadBtn.disabled = false;
          prog.classList.remove("on", "done");
          progFill.style.width = "0%";
          root.classList.remove("nlv-drop");
        }
      };

      fileInput.addEventListener("change", async () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = "";
        await uploadVideoFiles(files);
      });

      // ── whole-node drop area ──────────────────────────────────────────────
      const droppedVideoFiles = (event) =>
        Array.from(event.dataTransfer?.files || []).filter(
          (f) => isVideoName(f.name) || (f.type || "").startsWith("video/")
        );

      node.onDrop = async function (event) {
        event.preventDefault?.();
        event.stopPropagation?.();
        root.classList.remove("nlv-drop");
        const files = droppedVideoFiles(event);
        if (!files.length) {
          setStatus("Drop a video file (mp4, webm, mov, …).", true);
          return false;
        }
        await uploadVideoFiles(files);
        return false;
      };

      // DOM widgets swallow canvas drops, so mirror the handler on the element.
      root.addEventListener("dragover", (event) => {
        if (Array.from(event.dataTransfer?.types || []).includes("Files")) {
          event.preventDefault();
          event.stopPropagation();
          root.classList.add("nlv-drop");
        }
      });
      root.addEventListener("dragleave", () => root.classList.remove("nlv-drop"));
      root.addEventListener("drop", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        root.classList.remove("nlv-drop");
        const files = droppedVideoFiles(event);
        if (!files.length) {
          setStatus("Drop a video file (mp4, webm, mov, …).", true);
          return;
        }
        await uploadVideoFiles(files);
      });

      // Keep the preview in sync with the parameters that drive it.
      for (const name of [
        "chunk_length", "chunk", "force_fps", "max_seconds", "custom_path",
        "selection_mode", "range_start", "range_end",
      ]) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        const orig = widget.callback;
        widget.callback = function (...args) {
          orig?.apply(this, args);
          if (name === "custom_path") refreshList();
          if (name === "selection_mode") syncMode();
          scheduleInfo();
        };
      }

      // ── initial state ─────────────────────────────────────────────────────
      const originalExecuted = node.onExecuted;
      node.onExecuted = function (message) {
        originalExecuted?.apply(this, arguments);
        const payload = message?.video_info?.[0];
        if (payload) renderFromPayload(node, info, payload);
      };

      if (videoWidget) {
        const origVideoCb = videoWidget.callback;
        videoWidget.callback = function (...args) {
          origVideoCb?.apply(this, args);
          syncSelectValue();
          scheduleInfo();
        };
      }

      // Exposed so onConfigure (workflow load) can refresh without closure access.
      node._nlvScheduleInfo = scheduleInfo;
      node._nlvRefreshList = refreshList;
      node._nlvUpdatePreview = updatePreview;
      node._nlvSyncMode = syncMode;

      setTimeout(async () => {
        syncMode();
        await refreshList();
        scheduleInfo();
      }, 50);
    };

    // Re-sync the dropdown after a workflow is loaded.
    nodeType.prototype.onConfigure = function (data) {
      origOnConfigure?.call(this, data);
      const node = this;
      setTimeout(async () => {
        node._nlvSyncMode?.();
        const select = node._nlvSelect;
        const value = getWidget(node, "video")?.value || "";
        try {
          await node._nlvRefreshList?.();
        } catch (_) { /* ignore */ }
        if (select && value) {
          if (!Array.from(select.options).some((o) => o.value === value)) {
            const opt = document.createElement("option");
            opt.value = value;
            opt.textContent = value;
            select.appendChild(opt);
          }
          select.value = value;
        }
        node._nlvScheduleInfo?.();
      }, 100);
    };
  },
});
