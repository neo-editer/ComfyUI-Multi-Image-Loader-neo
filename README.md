# ComfyUI Multi-Image Loader 🖼️

**ComfyUI Multi-Image Loader** is a specialized node extension that enables seamless, interactive batch image loading directly within the ComfyUI interface. Say goodbye to manual folder paths and file-system navigation—just drag, drop, and process.

---

## 🚀 Features

*   **Interactive Drag & Drop**: Upload multiple images directly into the node widget from your local machine.
*   **No Folder Required**: Bypasses the need for pre-defined input folders; images are handled via a dedicated internal upload route.
*   **Unified Batch Tensor**: Automatically combines all uploaded images into a single `IMAGE` batch tensor `[B, H, W, C]`.
*   **Keep Proportion Fit**: The `keep_proportion` widget harmonizes inconsistent image dimensions with `stretch`, `resize`, `pad`, `crop` or `original`, plus a `crop_position` anchor (`center`, `top`, `bottom`, `left`, `right`).
*   **Persistent Storage**: The list of uploaded images is saved directly in your ComfyUI workflow JSON for easy multi-session work.
*   **Saved Image Groups**: The *Multi Image Multi Out* node can save the current image list as a reusable group (`💾 Save`) and restore or delete it later from the dropdown.
*   **Visual Previews**: The *Multi Image Multi Out* list shows a thumbnail for every loaded image, in output order.
*   **Multi-Tab Prompt**: A native-style multiline prompt box with clickable tabs — add, rename or remove tabs while keeping a single `STRING` output for the active tab.

---

## 🛠️ Components

1.  **`neo - Load Multiple Images`** (`NeoMultiImageLoader`): the core node for drag-and-drop image batches.
2.  **`neo - Multi Media Loader`** (`NeoMultiMediaLoader`): same node and features, but the drop zone also accepts **videos** (mp4, webm, mov, mkv, avi…) and **animated GIF / WebP**. Videos are decoded into frames with `ffmpeg` and then fed through the exact same pipeline as still images.
3.  **`neo - Get Native Image From List`**: picks one image out of the native (per-image original size) list output.
4.  **`neo - Scale Control`**, **`neo - From Batch to Grid`**: downstream helpers.
5.  **`neo - Load Video (Upload)`** (`NeoLoadVideoUpload`): dedicated video loader with upload button, chunk splitting, duration-preserving fps forcing and a seconds-based frame cap.
6.  **`neo - Multi-Tab Prompt`** (`NeoPromptTabs`): native-style multiline text box with clickable prompt tabs and a single `STRING` output for the active tab.
7.  **JavaScript Extension**: injects the custom drag-and-drop / file-picker widget into the ComfyUI graph.

### ✂️ Keep proportion (`keep_proportion`)

Controls how each source image is conformed to the shared output canvas.

| Value | Behaviour |
|---|---|
| `stretch` | Force the target size, distorting the aspect ratio |
| `resize` | Scale proportionally to fit inside the canvas |
| `pad` | Scale proportionally, then fill the leftover area with `bg_color` (default) |
| `crop` | Crop the source to the canvas aspect ratio **first**, then scale — no background bars |
| `original` | Keep native pixels, centred on the canvas |

`crop_position` anchors the `crop` step: `center`, `top`, `bottom`, `left`, `right`.
Legacy workflow values (`letterbox`, `fill`) are migrated automatically.

### 💾 Saved image groups (Multi Image Multi Out)

The *Multi Image Multi Out* node keeps a reusable library of image lists:

*   **💾 Save** — stores the current list under the first image's name (deduplicated, up to 50 groups).
*   **Dropdown** — restores a saved group, replacing the node's current list.
*   **🗑** — deletes the selected group.

Groups live in browser `localStorage` (`mimo_groups_v1`), so they are per-machine and
independent of the workflow JSON.

### 📑 Multi-Tab Prompt

**`neo - Multi-Tab Prompt`** (category `Latentnaut/Text`) behaves like the native
*Text (Multiline)* primitive, but holds several prompts in one node:

*   **Click a tab** to make it active. The `STRING` output always evaluates to
    the text of the active tab.
*   **`+`** adds a new tab named with the next free number (`2`, `3`, …) and
    switches to it. Tabs start with numeric names `1`, `2`, …
*   **`×`** removes a tab. The last remaining tab cannot be removed.
*   **Double-click a tab name** (or focus a tab and press `F2`) to rename it;
    `Enter` commits, `Esc` cancels.
*   The footer shows which tab is currently sent to the output and its character
    count.

All tabs and the active selection are stored in the workflow, so every prompt
survives saving, loading and duplicating the workflow. Each tab keeps its full
multiline text, and the node can be resized like any other ComfyUI node.

### 🎬 Multi Media Loader — video options

| Widget | Default | Meaning |
|---|---|---|
| `video_fps` | `8.0` | Frames per second sampled from a video |
| `video_max_frames` | `24` | Maximum frames decoded per video |
| `gif_max_frames` | `24` | Maximum frames decoded per animated image |

Decoded frames are cached under `ComfyUI/input/mil_frames/<hash>/`, keyed by the video's
path, size, mtime and sampling settings — re-running does not re-decode.

### 🎬 Load Video (Upload) — splitting, fps and cap

`neo - Load Video (Upload)` decodes a single video into an `IMAGE` batch. Drop a
video **anywhere on the node**, use the **⬆ Upload video** button, or pick one from
the dropdown of videos found in `ComfyUI/input` (or `custom_path`). It outputs
`images`, `frame_count`, `fps`, `info` and `audio`; the info panel on the node
shows the split plan before you run.

| Widget | Default | Meaning |
|---|---|---|
| `selection_mode` | `chunk` | `chunk` = split by length; `range` = manual start/end |
| `chunk_length` | `10.0` | Chunk length in seconds (chunk mode only) |
| `chunk` | `1` | Driven by the auto-filled **Part** dropdown |
| `range_start` | `0.0` | Range mode start in seconds |
| `range_end` | `0.0` | Range mode end in seconds; `0` = end of video |
| `force_fps` | `0.0` | `0` = source fps; e.g. `12` resamples to 12 fps |
| `max_seconds` | `10.0` | Decode at most this many seconds of the selection; `0` = no cap |
| `blank_seconds` | `0.0` | Insert blank frames next to the selection (duration in seconds); `0` = off |
| `blank_position` | `before` | Where the blanks go: `before`, `after`, or `both` (that many seconds on each side) |
| `blank_color` | `black` | Colour of the inserted frames (`black` / `white`) |

**Selecting a chunk.** The numeric chunk field is hidden. Once a video is
selected, the **Part** dropdown is filled from its duration, e.g.
`3/5 · 20.00s–30.00s (10.00s)`, plus `Whole video`. Out-of-range values are
clamped to the last part.

**Range vs chunks (no conflict).** `selection_mode` makes the two mutually
exclusive:

* `chunk` — uses `chunk_length` + the Part dropdown; `range_start/end` are hidden
  and ignored.
* `range` — uses `range_start` / `range_end`; `chunk_length` and the Part dropdown
  are hidden and ignored. `range_end = 0` means “to the end”.

`max_seconds` and `force_fps` apply afterwards, so they work the same in both
modes. A range with `start > end` is swapped, and an empty range is reported in
the info panel.

**Fast decode (VHS-style).** Frames are streamed from ffmpeg as raw RGB and
converted straight into the final float32 buffer, one frame at a time. There is
no full-stream PPM buffering and no per-frame PNG cache, so startup is not
dominated by image encoding/compression. Audio is only extracted when the source
actually has an audio stream.

**Splitting logic.** With duration $D$ and chunk length $L$:

$$N = \left\lceil D / L \right\rceil, \qquad
  \text{last} = D - (N-1)L$$

So a 40 s video with $L = 13$ gives 4 chunks: 13 + 13 + 13 + **1 s**. The node panel
displays the chunk count, the shorter last chunk, the selected range and the time
remaining after it.

**`force_fps` keeps duration.** It uses ffmpeg's `fps` filter, which duplicates or
drops frames to hit the target rate without retiming the clip: 24 fps × 5 s = 120
frames becomes 12 fps × 5 s = 60 frames (still 5 s). Sampling and chunking compose —
chunk boundaries are computed first, then the chunk is resampled.

**`max_seconds` is a time cap, not a frame cap.** It limits how much of the selected
chunk/range is decoded (e.g. a 13 s chunk with `max_seconds = 5` loads 5 s). Frames
are derived from `loaded_seconds × fps` only to stop ffmpeg early; the cap itself
stays constant when the fps changes.

**Preview.** The node embeds a video player for the exact selected window
(`start` + the `max_seconds` cap). The backend transcodes that window on demand to
a small H.264/AAC MP4 and caches it under `ComfyUI/input/mil_frames/previews/`.
The poster frame is pulled at the chunk start. Previews are capped at 30 s so a
long chunk doesn't trigger a huge transcode; the video itself is still loaded at
full selected length.

**Audio.** The `audio` output covers the same window as the frames and is
resampled to 44.1 kHz stereo for broad node compatibility. Videos without an audio
track return a silent track of matching duration, so the `AUDIO` socket is always
valid. The node panel reports the actual audio rate/channels.

### 📁 Custom path (`custom_path`)

Optional. Both new uploads **and** filename lookups use it:

* absolute path, e.g. `D:/projects/media`
* or a path relative to `ComfyUI/input`, e.g. `my_media`

Files outside `ComfyUI/input` are served to the UI through the
`/multi_image_loader/media_thumb` route (the standard `/view` endpoint cannot reach them).
Video thumbnails use the same route to show a poster frame.

---

## 📦 Installation

### 1. Manual installation
1.  Navigate to your `ComfyUI/custom_nodes/` folder.
2.  Clone the repository:
    ```bash
    git clone https://github.com/Latentnaut/ComfyUI-Multi-Image-Loader.git
    ```
3.  Restart ComfyUI and refresh your browser.

---

## 📖 Usage

1.  Add the **Load Multiple Images 🖼️** node (found under `image/loaders`).
2.  Click the widget or drag multiple files directly onto the node.
3.  Choose your `resize_mode`:
    *   `resize_to_first`: Resizes all images to match the dimensions of the first one in the batch.
    *   `none`: Attempt to stack (will fail if dimensions differ).
4.  Connect the output `image_batch` to any node that accepts batch image tensors (e.g., VAE Encode, Upscalers).

---

## 🤝 Contributing

Feedback and contributions are welcome! If you encounter issues or have feature requests for the UI, please open an issue on the repository.

*Created by [Latentnaut](https://github.com/Latentnaut/ComfyUI-Multi-Image-Loader)*
