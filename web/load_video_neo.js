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
    .nlv-btn{flex:0 0 auto;background:#333;color:#c9c9c9;border:1px solid #4a4a4a;border-radius:4px;
      padding:3px 8px;font-size:11px;cursor:pointer;white-space:nowrap}
    .nlv-btn:hover:not(:disabled){background:#414141;color:#fff}
    .nlv-btn:disabled{opacity:.4;cursor:default}
    .nlv-btn.up{background:#2d4a6b;border-color:#4a7ba8;color:#dce9f7}
    .nlv-btn.up:hover:not(:disabled){background:#37608a;color:#fff}
    .nlv-status{font-size:10px;color:#8a8a8a;min-height:12px}
    .nlv-status.err{color:#e08a8a}
    .nlv-info{background:#242424;border:1px solid #3a3a3a;border-radius:5px;padding:6px 7px;
      white-space:pre-wrap;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;
      color:#b9c9d8;max-height:100px;overflow:auto;min-height:54px}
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
    const short = i === total && Math.abs(dur - chunkLength) > 1e-6 ? " *" : "";
    addOption(i, `${i}/${total} · ${fmt(start)}–${fmt(end)}s (${fmt(dur)}s)${short}`);
  }
  if (total > MAX_OPTIONS) {
    addOption(String(total), `… ${total}/${total} · use the chunk field for parts > ${MAX_OPTIONS}`);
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

function renderFromProbe(panel, node, probe) {
  if (!panel) return;
  if (!probe || probe.error) {
    if (node?._nlvChunkSelect) node._nlvChunkSelect.innerHTML = "";
    panel.innerHTML = `<span class="dim">No video selected — upload or pick one above.</span>`;
    return;
  }

  const D = Number(probe.duration) || 0;
  const srcFps = Number(probe.fps) || 0;
  const floatChunk = numberValue(node, "chunk", 1);
  const chunk = Math.trunc(floatChunk);
  const L = numberValue(node, "chunk_length", 10);
  const forceFps = numberValue(node, "force_fps", 0);
  const cap = numberValue(node, "max_seconds", 0);

  const plan = computePlan(D, L, chunk);
  populatePartSelect(node, plan);
  const effectiveFps = forceFps > 0 ? forceFps : srcFps;
  const loaded = cap > 0 ? Math.min(plan.chunkDuration, cap) : plan.chunkDuration;
  const frameEstimate = effectiveFps > 0 ? Math.ceil(loaded * effectiveFps) : 0;

  const lines = [];
  const name = probe.name || probe.video || "(video)";
  lines.push(`<b>${escapeHtml(name)}</b>`);
  const dims = probe.width && probe.height ? ` · ${probe.width}×${probe.height}` : "";
  lines.push(`Duration: <b>${fmt(D)}s</b> · source <b>${fmt(srcFps)} fps</b>${dims}`);

  if (plan.total > 0) {
    const lastShorter = Math.abs(plan.last - L) > 1e-6 && plan.last > 0;
    const lastNote = lastShorter
      ? ` <span class="warn">(last ${fmt(plan.last)}s)</span>`
      : "";
    lines.push(`Split ${fmt(L)}s → <b>${plan.total}</b> chunk(s)${lastNote}`);
  } else {
    lines.push(`<span class="warn">Duration unknown — cannot split.</span>`);
  }

  if (plan.whole) {
    lines.push(`Selected: <span class="ok">whole video</span> (${fmt(D)}s)`);
  } else if (plan.total > 0) {
    lines.push(
      `Selected: <span class="ok">part ${plan.chunk}/${plan.total}</span> · ` +
      `${fmt(plan.start)}s–${fmt(plan.end)}s (${fmt(plan.chunkDuration)}s)`
    );
    lines.push(`Remaining after this chunk: <b>${fmt(plan.remaining)}s</b>`);
  }

  if (forceFps > 0) {
    lines.push(`FPS: ${fmt(srcFps)} → <b>${fmt(forceFps)}</b> (length preserved)`);
  }
  if (cap > 0) {
    const capped = cap < plan.chunkDuration;
    lines.push(
      `Cap: ${fmt(cap)}s` +
      (capped ? ` <span class="warn">(trims chunk to ${fmt(loaded)}s)</span>` : "") +
      (frameEstimate ? ` · ~${frameEstimate} frames` : "")
    );
  } else {
    lines.push(`Cap: disabled (0)`);
  }

  if (probe.has_audio) {
    const rate = Number(probe.audio_rate) || 0;
    const channels = Number(probe.audio_channels) || 0;
    lines.push(`Audio: <b>${rate ? rate : "?"} Hz</b> · ${channels || "?"} ch`);
  } else {
    lines.push(`Audio: <span class="warn">none (silent track)</span>`);
  }
  if (loaded > PREVIEW_MAX_SECONDS) {
    lines.push(`Preview: <span class="dim">first ${PREVIEW_MAX_SECONDS}s</span>`);
  }

  panel.innerHTML = lines.join("\n");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function renderFromPayload(node, panel, payload) {
  if (!panel || !payload) return;
  const lines = [];
  const name = payload.video || "(video)";
  const dims = payload.width && payload.height ? ` · ${payload.width}×${payload.height}` : "";
  lines.push(`<b>${escapeHtml(name)}</b>`);

  // Keep the dropdown aligned with what actually ran (backend may have clamped).
  if (payload.total_chunks > 0 || payload.whole_video) {
    populatePartSelect(node, {
      duration: payload.duration,
      chunkLength: payload.chunk_length,
      total: payload.total_chunks,
      chunk: payload.chunk,
      whole: payload.whole_video,
    });
  }
  // Preview exactly the window that was decoded (cap included).
  node._nlvUpdatePreview?.({
    start: payload.start,
    duration: payload.loaded_duration,
  });

  if (payload.whole_video) {
    lines.push(`Selected: <span class="ok">whole video</span> (${fmt(payload.duration)}s)`);
  } else if (payload.total_chunks > 0) {
    const lastShorter =
      Math.abs(payload.last_chunk_duration - payload.chunk_length) > 1e-6 &&
      payload.last_chunk_duration > 0;
    lines.push(
      `Split ${fmt(payload.chunk_length)}s → <b>${payload.total_chunks}</b> chunk(s)` +
      (lastShorter ? ` <span class="warn">(last ${fmt(payload.last_chunk_duration)}s)</span>` : "")
    );
    lines.push(
      `Selected: <span class="ok">part ${payload.chunk}/${payload.total_chunks}</span> · ` +
      `${fmt(payload.start)}s–${fmt(payload.end)}s (${fmt(payload.chunk_duration)}s)`
    );
    lines.push(`Remaining after this chunk: <b>${fmt(payload.remaining)}s</b>`);
  }

  if (payload.effective_fps > 0) {
    lines.push(`Output fps: <b>${fmt(payload.effective_fps)}</b>`);
  }
  lines.push(
    `Loaded: <b>${payload.frame_count}</b> frame(s) = ` +
    `<b>${fmt(payload.loaded_duration)}s</b>` +
    (payload.max_seconds > 0 ? ` <span class="dim">(cap ${fmt(payload.max_seconds)}s)</span>` : "")
  );
  if (payload.has_audio && !payload.audio_silent) {
    lines.push(`Audio: <b>${payload.audio_rate || "?"} Hz</b> · ${payload.audio_channels || "?"} ch`);
  } else if (payload.has_audio) {
    lines.push(`Audio: <span class="warn">extraction failed (silent)</span>`);
  } else {
    lines.push(`Audio: <span class="warn">none (silent track)</span>`);
  }
  if (payload.loaded_duration > PREVIEW_MAX_SECONDS) {
    lines.push(`Preview: <span class="dim">first ${PREVIEW_MAX_SECONDS}s</span>`);
  }
  if (payload.warning) lines.push(`<span class="warn">Note: ${escapeHtml(payload.warning)}</span>`);

  panel.innerHTML = lines.join("\n");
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
      if (!node.size || node.size[0] < 300) node.setSize([380, 680]);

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

      pickRow.append(select, refreshBtn, uploadBtn);
      root.append(pickRow, partRow, preview, status, info);
      root.append(fileInput);

      node._nlvSelect = select;
      node._nlvInfo = info;
      node._nlvChunkSelect = chunkSelect;
      node._nlvStatus = status;
      node._nlvPreview = preview;
      node._nlvRoot = root;

      node.addDOMWidget("nlv_picker", "NeoVideoPicker", root, {
        serialize: false,
        hideOnZoom: false,
        getValue() { return ""; },
        setValue() {},
        computeSize(width) {
          return [width || node.size?.[0] || 380, 360];
        },
      });

      // Hide the raw `video` widget — the dropdown above owns the value.
      // NOTE: never set w.type = "converted-widget" (would shift widgets_values).
      setTimeout(() => {
        if (!videoWidget) return;
        videoWidget.computeSize = () => [0, -4];
        videoWidget.draw = function () {};
        if (videoWidget.inputEl) {
          videoWidget.inputEl.style.display = "none";
          videoWidget.inputEl.type = "hidden";
        }
        if (videoWidget.element) videoWidget.element.style.display = "none";
        node.setDirtyCanvas(true, true);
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
          const plan = computePlan(
            currentProbe.duration,
            numberValue(node, "chunk_length", 10),
            Math.trunc(numberValue(node, "chunk", 1))
          );
          const cap = numberValue(node, "max_seconds", 0);
          if (plan.whole) {
            start = 0;
            duration = cap > 0 ? Math.min(plan.duration, cap) : plan.duration;
          } else {
            start = plan.start;
            duration = cap > 0 ? Math.min(plan.chunkDuration, cap) : plan.chunkDuration;
          }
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

      fileInput.addEventListener("change", async () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = "";
        if (!files.length) return;

        uploadBtn.disabled = true;
        setStatus(`Uploading ${files.length} file(s)…`);
        try {
          const form = new FormData();
          for (const file of files) form.append("images", file, file.name);
          const resp = await fetch(UPLOAD_URL, { method: "POST", body: form });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const json = await resp.json();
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
        }
      });

      // Keep the preview in sync with the parameters that drive it.
      for (const name of ["chunk_length", "chunk", "force_fps", "max_seconds", "custom_path"]) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        const orig = widget.callback;
        widget.callback = function (...args) {
          orig?.apply(this, args);
          if (name === "custom_path") refreshList();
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

      setTimeout(async () => {
        await refreshList();
        scheduleInfo();
      }, 50);
    };

    // Re-sync the dropdown after a workflow is loaded.
    nodeType.prototype.onConfigure = function (data) {
      origOnConfigure?.call(this, data);
      const node = this;
      setTimeout(async () => {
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
