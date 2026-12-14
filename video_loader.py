"""
Neo Load Video (Upload)
=======================

A small, dependency-light video loader built on the ffmpeg helper already used
by ``media_loader``.  It adds three things a plain "decode every frame" loader
does not have:

1. **Chunking** — split a video into pieces of a fixed length.  The last piece
   is allowed to be shorter; its length is reported to the node UI.
   ``chunk`` selects which piece to load (1-based, ``-1`` = whole video).

2. **Duration-preserving fps forcing** — ``force_fps`` resamples the frames
   (e.g. 24 fps -> 12 fps) while keeping the clip's wall-clock length.
   ffmpeg's ``fps`` filter duplicates/drops frames, so 5 s @ 24 fps becomes
   5 s @ 12 fps (60 frames), not a 2.5 s clip.

3. **Seconds-based cap** — ``max_seconds`` limits how much of the selected
   chunk is decoded, independent of the frame rate.  ``0`` disables the cap.

All timing work happens *after* the chunk is selected, so the two features
compose: a 13 s chunk with ``max_seconds = 5`` loads the first 5 s of that chunk.
"""

import asyncio
import json
import math
import os
import re
import shutil
import subprocess
import threading
from pathlib import Path

import numpy as np
import torch
from aiohttp import web
from server import PromptServer
import folder_paths

from .media_loader import (
    VIDEO_EXTS,
    CACHE_SUBFOLDER,
    _cache_key,
    _ffmpeg_bin,
    _input_dir,
    resolve_media_path,
)


# ─── ffmpeg / ffprobe helpers ────────────────────────────────────────────────

def _ffprobe_bin():
    """Locate ffprobe (imageio-ffmpeg ships ffmpeg only, but often side-by-side)."""
    exe = shutil.which("ffprobe")
    if exe:
        return exe
    ffmpeg = _ffmpeg_bin()
    if ffmpeg:
        suffix = ".exe" if os.name == "nt" else ""
        candidate = Path(ffmpeg).with_name(f"ffprobe{suffix}")
        if candidate.is_file():
            return str(candidate)
    return None


def _as_float(value, default=0.0):
    try:
        result = float(value)
        return result if math.isfinite(result) else default
    except (TypeError, ValueError):
        return default


def _parse_rate(value):
    """'24000/1001' -> 23.976; '24' -> 24.0."""
    if not value or value in ("N/A", "0/0"):
        return 0.0
    try:
        if "/" in str(value):
            num, den = str(value).split("/", 1)
            den_f = _as_float(den)
            return _as_float(num) / den_f if den_f else 0.0
        return _as_float(value)
    except Exception:
        return 0.0


_PROBE_CACHE = {}


def probe_video(path: Path) -> dict:
    """Return duration / fps / size / audio info for ``path`` (cached)."""
    try:
        stat = path.stat()
        cache_key = (str(path.resolve()), stat.st_size, int(stat.st_mtime))
    except OSError:
        cache_key = (str(path), 0, 0)

    cached = _PROBE_CACHE.get(cache_key)
    if cached is not None:
        return dict(cached)

    info = {
        "duration": 0.0,
        "fps": 0.0,
        "width": 0,
        "height": 0,
        "frames": 0,
        "duration_source": "unknown",
        "has_audio": False,
        "audio_channels": 0,
        "audio_rate": 0,
    }

    probe = _ffprobe_bin()
    if probe:
        cmd = [
            probe, "-v", "error",
            "-show_entries",
            "stream=codec_type,width,height,avg_frame_rate,r_frame_rate,duration,nb_frames,channels,sample_rate:format=duration",
            "-of", "json", str(path),
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True)
            if proc.returncode == 0 and proc.stdout:
                data = json.loads(proc.stdout.decode(errors="ignore"))
                streams = data.get("streams") or []
                fmt = data.get("format") or {}

                video_stream = next(
                    (s for s in streams if s.get("codec_type") == "video"), {}
                )
                audio_stream = next(
                    (s for s in streams if s.get("codec_type") == "audio"), {}
                )

                info["width"] = int(_as_float(video_stream.get("width"), 0))
                info["height"] = int(_as_float(video_stream.get("height"), 0))
                info["fps"] = (
                    _parse_rate(video_stream.get("avg_frame_rate"))
                    or _parse_rate(video_stream.get("r_frame_rate"))
                )

                duration = _as_float(video_stream.get("duration"), 0.0)
                if duration > 0:
                    info["duration_source"] = "stream"
                else:
                    duration = _as_float(fmt.get("duration"), 0.0)
                    if duration > 0:
                        info["duration_source"] = "format"
                info["duration"] = max(0.0, duration)

                info["frames"] = int(_as_float(video_stream.get("nb_frames"), 0))

                if audio_stream:
                    info["has_audio"] = True
                    info["audio_channels"] = int(
                        _as_float(audio_stream.get("channels"), 0)
                    )
                    info["audio_rate"] = int(
                        _as_float(audio_stream.get("sample_rate"), 0)
                    )
        except Exception as e:  # pragma: no cover - probe is best effort
            print(f"[NLV] ffprobe failed for {path.name}: {e}")

    # Fallback: parse `ffmpeg -i` banner (duration / fps / dimensions / audio).
    if not info["duration"] or not info["fps"] or not info["width"]:
        ffmpeg = _ffmpeg_bin()
        if ffmpeg:
            try:
                proc = subprocess.run(
                    [ffmpeg, "-hide_banner", "-i", str(path)],
                    capture_output=True,
                )
                text = (proc.stderr or b"").decode(errors="ignore")
                if not info["duration"]:
                    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", text)
                    if m:
                        hours, minutes, seconds = m.groups()
                        info["duration"] = (
                            int(hours) * 3600 + int(minutes) * 60 + float(seconds)
                        )
                        info["duration_source"] = "ffmpeg"
                if not info["fps"]:
                    m = re.search(r"(\d+(?:\.\d+)?)\s*fps", text)
                    if m:
                        info["fps"] = _as_float(m.group(1))
                if not info["width"]:
                    m = re.search(r"Video:.*?(\d{2,5})x(\d{2,5})", text)
                    if m:
                        info["width"], info["height"] = int(m.group(1)), int(m.group(2))
                if not info["has_audio"]:
                    m = re.search(r"Audio:\s*([^\n]+)", text)
                    if m:
                        info["has_audio"] = True
                        line = m.group(1)
                        rate = re.search(r"(\d{2,6})\s*Hz", line)
                        if rate:
                            info["audio_rate"] = int(rate.group(1))
                        if "mono" in line.lower():
                            info["audio_channels"] = 1
                        elif "stereo" in line.lower():
                            info["audio_channels"] = 2
            except Exception as e:  # pragma: no cover - best effort
                print(f"[NLV] ffmpeg probe failed for {path.name}: {e}")

    if not info["frames"] and info["duration"] > 0 and info["fps"] > 0:
        info["frames"] = int(round(info["duration"] * info["fps"]))

    _PROBE_CACHE[cache_key] = dict(info)
    return info


# ─── split planning ──────────────────────────────────────────────────────────

def build_split_plan(duration: float, chunk_length: float, chunk: int) -> dict:
    """Compute chunk boundaries without ever leaving an empty last chunk.

    ``chunk`` is 1-based; ``-1`` means the whole video.
    """
    duration = max(0.0, _as_float(duration, 0.0))
    chunk_length = max(0.01, _as_float(chunk_length, 10.0))
    try:
        chunk = int(chunk)
    except (TypeError, ValueError):
        chunk = 1

    plan = {
        "duration": duration,
        "chunk_length": chunk_length,
        "total_chunks": 0,
        "chunk": chunk,
        "start": 0.0,
        "end": duration,
        "chunk_duration": duration,
        "last_chunk_duration": 0.0,
        "remaining": 0.0,
        "whole_video": chunk == -1,
        "warning": "",
    }

    if duration <= 0:
        plan["warning"] = "could not determine video duration"
        if chunk != -1:
            # Best effort: decode one chunk-length window from the start.
            plan["start"] = 0.0
            plan["end"] = chunk_length
            plan["chunk_duration"] = chunk_length
        return plan

    # Number of pieces. Subtract a tiny epsilon so exact multiples (40 / 10)
    # don't produce a phantom 0-second chunk from float error.
    total = max(1, int(math.ceil((duration / chunk_length) - 1e-9)))
    last = duration - (total - 1) * chunk_length
    if last <= 1e-6 and total > 1:
        total -= 1
        last = chunk_length

    plan["total_chunks"] = total
    plan["last_chunk_duration"] = last

    if chunk == -1:
        plan["start"] = 0.0
        plan["end"] = duration
        plan["chunk_duration"] = duration
        plan["remaining"] = 0.0
        return plan

    index = min(max(chunk - 1, 0), total - 1)
    plan["chunk"] = index + 1
    plan["start"] = index * chunk_length
    plan["end"] = min(plan["start"] + chunk_length, duration)
    plan["chunk_duration"] = max(0.0, plan["end"] - plan["start"])
    plan["remaining"] = max(0.0, duration - plan["end"])
    if chunk - 1 != index:
        plan["warning"] = (
            f"chunk {chunk} is out of range (1..{total}); using {index + 1}"
        )
    return plan


def build_range_plan(duration: float, range_start: float, range_end: float) -> dict:
    """Manual start/end selection (seconds). ``range_end = 0`` means video end.

    Range mode is an alternative to chunk mode — the two never combine, which
    keeps their semantics unambiguous.
    """
    duration = max(0.0, _as_float(duration, 0.0))
    start = max(0.0, _as_float(range_start, 0.0))
    end = _as_float(range_end, 0.0)
    warning = ""

    if duration <= 0:
        warning = "could not determine video duration"
        if end > start:
            seg = end - start
        else:
            seg = 10.0
        end = start + max(0.01, seg)
        return {
            "duration": 0.0,
            "chunk_length": max(0.01, seg),
            "total_chunks": 0,
            "chunk": -1,
            "start": start,
            "end": end,
            "chunk_duration": max(0.01, seg),
            "last_chunk_duration": 0.0,
            "remaining": 0.0,
            "whole_video": False,
            "selection_mode": "range",
            "range_start": start,
            "range_end": end,
            "warning": warning,
        }

    start = min(start, duration)
    end = duration if end <= 0 else min(max(end, 0.0), duration)
    if end < start:
        start, end = end, start
        warning = "range start/end swapped"
    seg = max(0.0, end - start)
    if seg <= 1e-9:
        warning = (warning + "; " if warning else "") + "empty range"

    return {
        "duration": duration,
        "chunk_length": max(0.01, seg),
        "total_chunks": 0,
        "chunk": -1,
        "start": start,
        "end": end,
        "chunk_duration": seg,
        "last_chunk_duration": 0.0,
        "remaining": max(0.0, duration - end),
        "whole_video": start <= 1e-9 and end >= duration - 1e-9,
        "selection_mode": "range",
        "range_start": start,
        "range_end": end,
        "warning": warning,
    }


# ─── frame decoding ──────────────────────────────────────────────────────────

def extract_video_segment(path: Path, width: int, height: int, start: float,
                          duration: float, fps: float = 0.0,
                          max_frames: int = 0):
    """Stream frames from ffmpeg as raw RGB and return a float32 array.

    Mirrors VHS's ffmpeg approach: ffmpeg emits ``rawvideo`` and we read one
    frame's worth of bytes at a time.  This avoids buffering a complete PPM
    stream in memory and avoids writing/reading per-frame PNGs (both were
    very slow for long or high-resolution clips).

    ``fps = 0`` keeps the source frame rate.  A positive ``fps`` applies
    ffmpeg's ``fps`` filter, which resamples without changing the clip length.
    """
    exe = _ffmpeg_bin()
    empty = np.empty((0, 1, 1, 3), dtype=np.float32)
    if not exe:
        print("[NLV] ffmpeg not found - install ffmpeg or `pip install imageio-ffmpeg`.")
        return empty

    if width <= 0 or height <= 0:
        info = probe_video(path)
        width = max(0, int(info.get("width") or 0))
        height = max(0, int(info.get("height") or 0))
    if width <= 0 or height <= 0:
        print(f"[NLV] could not determine video dimensions for {path.name}")
        return empty

    start = max(0.0, _as_float(start, 0.0))
    duration = max(0.0, _as_float(duration, 0.0))
    fps = max(0.0, _as_float(fps, 0.0))
    max_frames = max(0, int(max_frames or 0))

    cmd = [exe, "-v", "error", "-nostdin"]
    # Accurate seek: -ss before -i decodes and discards up to the timestamp.
    if start > 0:
        cmd += ["-ss", f"{start:.6f}"]
    cmd += ["-i", str(path)]
    if duration > 0:
        cmd += ["-t", f"{duration:.6f}"]
    if fps > 0:
        cmd += ["-vf", f"fps={fps:.8f}"]
    cmd += ["-an", "-sn"]
    if max_frames > 0:
        cmd += ["-frames:v", str(max_frames)]
    cmd += ["-f", "rawvideo", "-pix_fmt", "rgb24", "-"]

    frame_bytes = width * height * 3

    # Preallocate the final float32 buffer when the frame count is known.
    # (The +2 covers fps-filter rounding when no frame cap was supplied.)
    expected = max_frames
    if expected <= 0 and fps > 0 and duration > 0:
        expected = int(math.ceil(duration * fps)) + 2

    frames = None
    if expected > 0:
        try:
            frames = np.empty((expected, height, width, 3), dtype=np.float32)
        except MemoryError:
            frames = None
    collected = [] if frames is None else None
    count = 0

    try:
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
        )
    except Exception as e:
        print(f"[NLV] ffmpeg failed to start: {e}")
        return empty

    try:
        while True:
            data = proc.stdout.read(frame_bytes)
            if not data or len(data) < frame_bytes:
                break
            raw_frame = np.frombuffer(data, dtype=np.uint8).reshape(
                height, width, 3
            )
            if frames is not None and count < len(frames):
                # uint8 -> float32 straight into the final buffer: no
                # per-frame temporary and no second full-size copy.
                np.divide(raw_frame, np.float32(255.0), out=frames[count],
                          dtype=np.float32)
            else:
                frame = np.divide(raw_frame, np.float32(255.0), dtype=np.float32)
                if frames is not None:
                    # More frames than estimated: switch to a growable list.
                    collected = list(frames[:count])
                    frames = None
                collected.append(frame)
            count += 1
            if max_frames > 0 and count >= max_frames:
                break
    finally:
        try:
            proc.stdout.close()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass

    if frames is not None:
        return frames[:count]
    if collected:
        return np.stack(collected, axis=0)
    return empty


def _frames_to_tensor(frames):
    if frames is None:
        return torch.zeros((1, 64, 64, 3), dtype=torch.float32)
    if isinstance(frames, np.ndarray):
        if frames.ndim < 4 or frames.shape[0] == 0:
            return torch.zeros((1, 64, 64, 3), dtype=torch.float32)
        return torch.from_numpy(frames)
    if not frames:
        return torch.zeros((1, 64, 64, 3), dtype=torch.float32)
    return torch.from_numpy(np.stack(frames, axis=0))


# ─── audio ───────────────────────────────────────────────────────────────────

AUDIO_SAMPLE_RATE = 44100
AUDIO_CHANNELS = 2


def silent_audio(duration: float, sample_rate: int = AUDIO_SAMPLE_RATE,
                 channels: int = AUDIO_CHANNELS):
    """ComfyUI AUDIO dict of silence (used when a video has no audio stream)."""
    count = max(1, int(round(max(0.0, _as_float(duration, 0.0)) * sample_rate)))
    return {
        "waveform": torch.zeros((1, channels, count), dtype=torch.float32),
        "sample_rate": int(sample_rate),
    }


def extract_audio_segment(path: Path, start: float, duration: float,
                          sample_rate: int = AUDIO_SAMPLE_RATE,
                          channels: int = AUDIO_CHANNELS):
    """Decode the audio of a segment to a ComfyUI AUDIO dict (None if silent)."""
    exe = _ffmpeg_bin()
    if not exe:
        return None

    start = max(0.0, _as_float(start, 0.0))
    duration = max(0.0, _as_float(duration, 0.0))

    cmd = [exe, "-v", "error", "-nostdin"]
    if start > 0:
        cmd += ["-ss", f"{start:.6f}"]
    cmd += ["-i", str(path)]
    if duration > 0:
        cmd += ["-t", f"{duration:.6f}"]
    cmd += [
        "-vn", "-sn", "-dn",
        "-ac", str(channels), "-ar", str(sample_rate),
        "-f", "s16le", "-acodec", "pcm_s16le", "-",
    ]

    try:
        proc = subprocess.run(cmd, capture_output=True)
    except Exception as e:
        print(f"[NLV] audio ffmpeg failed to start: {e}")
        return None

    if proc.returncode != 0 or not proc.stdout:
        return None

    raw = np.frombuffer(proc.stdout, dtype=np.int16)
    frames = raw.size // channels
    if frames <= 0:
        return None
    samples = raw[: frames * channels].reshape(frames, channels).astype(np.float32)
    samples /= 32768.0
    waveform = torch.from_numpy(np.ascontiguousarray(samples.T)).unsqueeze(0)
    return {"waveform": waveform, "sample_rate": int(sample_rate)}


# ─── preview clip ────────────────────────────────────────────────────────────

PREVIEW_SUBFOLDER = "previews"
PREVIEW_MAX_SECONDS = 30.0
_PREVIEW_LOCK = threading.Lock()


def _preview_path(path: Path, start: float, duration: float) -> Path:
    tag = f"prev2|{start:.3f}|{duration:.3f}"
    out_dir = _input_dir() / CACHE_SUBFOLDER / PREVIEW_SUBFOLDER
    out_dir.mkdir(parents=True, exist_ok=True)
    return out_dir / f"{_cache_key(path, tag)}.mp4"


def generate_preview(path: Path, start: float, duration: float,
                     has_audio: bool = True) -> Path:
    """Render the selected segment to a browser-playable MP4 (cached).

    Returns the path, or None on failure.  The clip is capped to
    PREVIEW_MAX_SECONDS so long chunks don't trigger a huge transcode.
    """
    exe = _ffmpeg_bin()
    if not exe:
        return None

    start = max(0.0, _as_float(start, 0.0))
    duration = max(0.0, _as_float(duration, 0.0))
    if duration > PREVIEW_MAX_SECONDS:
        duration = PREVIEW_MAX_SECONDS

    out_path = _preview_path(path, start, duration)

    with _PREVIEW_LOCK:
        try:
            if out_path.is_file() and out_path.stat().st_size > 0:
                return out_path
        except OSError:
            pass

        def _run(video_codec_args, audio_args):
            cmd = [exe, "-v", "error", "-nostdin"]
            if start > 0:
                cmd += ["-ss", f"{start:.6f}"]
            cmd += ["-i", str(path)]
            if duration > 0:
                cmd += ["-t", f"{duration:.6f}"]
            # Small preview canvas; -2 keeps the aspect ratio and even height.
            cmd += ["-vf", "scale=640:-2"]
            cmd += video_codec_args
            cmd += audio_args
            cmd += ["-movflags", "+faststart", "-y", str(out_path)]
            try:
                proc = subprocess.run(cmd, capture_output=True)
            except Exception as e:
                print(f"[NLV] preview ffmpeg failed to start: {e}")
                return False
            if proc.returncode != 0:
                err = (proc.stderr or b"").decode(errors="ignore").strip()
                print(f"[NLV] preview ffmpeg failed: {err[:300]}")
                try:
                    out_path.unlink(missing_ok=True)
                except OSError:
                    pass
                return False
            return True

        # First choice: H.264 + AAC.
        ok = _run(
            ["-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
             "-pix_fmt", "yuv420p"],
            (["-c:a", "aac", "-b:a", "96k", "-ac", "2"] if has_audio else ["-an"]),
        )
        if not ok and has_audio:
            # Some builds lack AAC; retry video-only rather than failing the preview.
            ok = _run(
                ["-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
                 "-pix_fmt", "yuv420p"],
                ["-an"],
            )
        if not ok:
            # Last resort for builds without libx264 (browser support varies).
            ok = _run(["-c:v", "mpeg4", "-q:v", "5", "-pix_fmt", "yuv420p"],
                      ["-an"])
        if not ok:
            return None
        return out_path


async def _serve_file_with_range(request, file_path: Path, content_type: str):
    """Serve a file with basic HTTP Range support (needed for <video> seeking)."""
    try:
        file_size = file_path.stat().st_size
    except OSError:
        return web.Response(status=404)

    range_header = request.headers.get("Range", "")
    if range_header:
        match = re.match(r"bytes=(\d*)-(\d*)", range_header)
        if match:
            if match.group(1) == "" and match.group(2):
                # Suffix range: last N bytes (e.g. bytes=-500).
                suffix = max(0, int(match.group(2)))
                start = max(0, file_size - suffix)
                end = file_size - 1
            else:
                start = int(match.group(1) or 0)
                end = int(match.group(2)) if match.group(2) else file_size - 1
            start = max(0, start)
            end = min(end, file_size - 1)
            if start > end or start >= file_size:
                return web.Response(
                    status=416,
                    headers={"Content-Range": f"bytes */{file_size}"},
                )
            length = end - start + 1
            response = web.StreamResponse(status=206, headers={
                "Content-Type": content_type,
                "Content-Range": f"bytes {start}-{end}/{file_size}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(length),
                "Cache-Control": "public, max-age=86400",
            })
            await response.prepare(request)
            with open(file_path, "rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(64 * 1024, remaining))
                    if not chunk:
                        break
                    await response.write(chunk)
                    remaining -= len(chunk)
            await response.write_eof()
            return response

    response = web.StreamResponse(headers={
        "Content-Type": content_type,
        "Content-Length": str(file_size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
    })
    await response.prepare(request)
    with open(file_path, "rb") as handle:
        while True:
            chunk = handle.read(64 * 1024)
            if not chunk:
                break
            await response.write(chunk)
    await response.write_eof()
    return response


# ─── video listing (for the frontend picker) ─────────────────────────────────

def _list_dirs(custom_path: str = ""):
    dirs = []
    custom = (custom_path or "").strip()
    if custom:
        base = Path(os.path.expanduser(custom))
        if not base.is_absolute():
            base = _input_dir() / base
        dirs.append(base)
    dirs.append(_input_dir())
    return dirs


def list_videos(custom_path: str = ""):
    names = []
    seen = set()
    for directory in _list_dirs(custom_path):
        try:
            if not directory.is_dir():
                continue
            for entry in sorted(directory.iterdir()):
                if not entry.is_file():
                    continue
                if entry.suffix.lower() not in VIDEO_EXTS:
                    continue
                if entry.name in seen:
                    continue
                seen.add(entry.name)
                names.append(entry.name)
        except OSError:
            continue
    return names


# ─── HTTP routes ─────────────────────────────────────────────────────────────

@PromptServer.instance.routes.get("/neo_video/list")
async def neo_video_list(request):
    custom_path = request.query.get("custom_path", "")
    loop = asyncio.get_event_loop()
    names = await loop.run_in_executor(None, lambda: list_videos(custom_path))
    return web.json_response({"videos": names})


@PromptServer.instance.routes.get("/neo_video/info")
async def neo_video_info(request):
    filename = request.query.get("video", "")
    custom_path = request.query.get("custom_path", "")
    if not filename:
        return web.json_response({"error": "missing video"}, status=400)

    loop = asyncio.get_event_loop()

    def _run():
        path = resolve_media_path(filename, custom_path)
        if path is None:
            return None
        info = probe_video(path)
        info["video"] = filename
        info["name"] = path.name
        try:
            info["mtime"] = int(path.stat().st_mtime)
        except OSError:
            info["mtime"] = 0
        return info

    info = await loop.run_in_executor(None, _run)
    if info is None:
        return web.json_response({"error": f"not found: {filename}"}, status=404)
    return web.json_response(info)


@PromptServer.instance.routes.get("/neo_video/preview")
async def neo_video_preview(request):
    """Transcode the selected segment to a small browser-playable MP4."""
    filename = request.query.get("video", "")
    custom_path = request.query.get("custom_path", "")
    if not filename:
        return web.Response(status=400, text="missing video")

    start = max(0.0, _as_float(request.query.get("start"), 0.0))
    duration = _as_float(request.query.get("duration"), 0.0)
    # An unknown/absent duration means "whole video" — still cap the transcode.
    if duration <= 0.0 or duration > PREVIEW_MAX_SECONDS:
        duration = PREVIEW_MAX_SECONDS

    loop = asyncio.get_event_loop()

    def _run():
        path = resolve_media_path(filename, custom_path)
        if path is None:
            return "notfound", None
        info = probe_video(path)
        out = generate_preview(
            path, start, duration, has_audio=bool(info.get("has_audio"))
        )
        if out is None:
            return "failed", None
        return "ok", out

    status, out_path = await loop.run_in_executor(None, _run)
    if status == "notfound":
        return web.Response(status=404, text=f"not found: {filename}")
    if out_path is None:
        return web.Response(status=500, text="preview generation failed")
    return await _serve_file_with_range(request, out_path, "video/mp4")


# ─── node ────────────────────────────────────────────────────────────────────

class NeoLoadVideoUpload:
    """Load a video (with upload / picker in the node) as an IMAGE batch."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # The React/JS extension replaces this hidden field with an
                # upload button + video picker.  Keeping it a STRING avoids
                # ComfyUI combo validation breaking when a file is renamed.
                "video": ("STRING", {
                    "default": "",
                    "multiline": False,
                    "tooltip": "Video file in ComfyUI/input (or custom_path).",
                }),
                "chunk_length": ("FLOAT", {
                    "default": 10.0, "min": 0.1, "max": 100000.0,
                    "step": 0.1, "display": "number",
                    "tooltip": "Length of each chunk in seconds. The last chunk "
                               "is allowed to be shorter.",
                }),
                "chunk": ("INT", {
                    "default": 1, "min": -1, "max": 100000, "step": 1,
                    "display": "number",
                    "tooltip": "Which chunk to load (1-based). -1 loads the "
                               "whole video and ignores chunk_length.",
                }),
                "force_fps": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 240.0,
                    "step": 0.01, "display": "number",
                    "tooltip": "0 = keep the source frame rate. A value like 12 "
                               "resamples to 12 fps without changing the clip "
                               "length (frames are dropped/duplicated).",
                }),
                "max_seconds": ("FLOAT", {
                    "default": 10.0, "min": 0.0, "max": 100000.0,
                    "step": 0.1, "display": "number",
                    "tooltip": "Decode at most this many seconds from the "
                               "selected chunk. 0 = no cap.",
                }),
                # Appended after the existing widgets so older workflows keep
                # their widgets_values positions.
                "selection_mode": (["chunk", "range"], {
                    "default": "chunk",
                    "tooltip": "chunk: split by chunk_length and pick one part. "
                               "range: use range_start/range_end manually. "
                               "The two modes never combine.",
                }),
                "range_start": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 100000.0,
                    "step": 0.1, "display": "number",
                    "tooltip": "Range mode: start time in seconds.",
                }),
                "range_end": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 100000.0,
                    "step": 0.1, "display": "number",
                    "tooltip": "Range mode: end time in seconds. 0 = end of video.",
                }),
                "blank_seconds": ("FLOAT", {
                    "default": 0.0, "min": 0.0, "max": 100000.0,
                    "step": 0.1, "display": "number",
                    "tooltip": "Insert this many seconds of blank frames next to "
                               "the selected chunk/range. 0 = off. With "
                               "'both', that many seconds are added on each side.",
                }),
                "blank_position": (["before", "after", "both"], {
                    "default": "before",
                    "tooltip": "Where the blank frames go relative to the "
                               "loaded chunk/range.",
                }),
                "blank_color": (["black", "white"], {
                    "default": "black",
                    "tooltip": "Colour of the inserted blank frames.",
                }),
            },
            "optional": {
                "custom_path": ("STRING", {
                    "default": "",
                    "multiline": False,
                    "tooltip": "Optional folder (absolute, or relative to "
                               "ComfyUI/input) to look for videos in.",
                }),
            },
        }

    RETURN_TYPES = ("IMAGE", "INT", "FLOAT", "STRING", "AUDIO")
    RETURN_NAMES = ("images", "frame_count", "fps", "info", "audio")
    FUNCTION = "load_video"
    CATEGORY = "image/loaders"
    OUTPUT_NODE = False

    @classmethod
    def IS_CHANGED(cls, video="", chunk_length=10.0, chunk=1, force_fps=0.0,
                   max_seconds=10.0, custom_path="", selection_mode="chunk",
                   range_start=0.0, range_end=0.0, blank_seconds=0.0,
                   blank_position="before", blank_color="black"):
        mtime = "none"
        path = resolve_media_path(video, custom_path)
        if path is not None:
            try:
                stat = path.stat()
                mtime = f"{stat.st_size}:{int(stat.st_mtime)}"
            except OSError:
                pass
        return (
            f"{video}|{chunk_length}|{chunk}|{force_fps}|{max_seconds}|"
            f"{custom_path}|{selection_mode}|{range_start}|{range_end}|"
            f"{blank_seconds}|{blank_position}|{blank_color}|{mtime}"
        )

    def load_video(self, video="", chunk_length=10.0, chunk=1, force_fps=0.0,
                   max_seconds=10.0, custom_path="", selection_mode="chunk",
                   range_start=0.0, range_end=0.0, blank_seconds=0.0,
                   blank_position="before", blank_color="black"):
        video = (video or "").strip()
        if not video:
            raise ValueError(
                "Load Video: no video selected. Upload a video or pick one "
                "from the node's dropdown."
            )

        path = resolve_media_path(video, custom_path)
        if path is None:
            raise ValueError(
                f"Load Video: could not find '{video}'. Looked in "
                f"{custom_path or 'ComfyUI/input'}."
            )

        probe = probe_video(path)
        source_fps = probe["fps"]
        mode = (selection_mode or "chunk").strip().lower()
        if mode not in ("chunk", "range"):
            mode = "chunk"
        if mode == "range":
            plan = build_range_plan(probe["duration"], range_start, range_end)
            plan["chunk_length"] = max(0.01, _as_float(chunk_length, 10.0))
        else:
            plan = build_split_plan(probe["duration"], chunk_length, chunk)

        effective_fps = _as_float(force_fps, 0.0)
        if effective_fps <= 0:
            effective_fps = source_fps

        chunk_duration = plan["chunk_duration"]
        if chunk_duration <= 0:
            chunk_duration = max(0.01, _as_float(chunk_length, 10.0))
            plan["chunk_duration"] = chunk_duration

        cap = _as_float(max_seconds, 0.0)
        loaded_duration = chunk_duration if cap <= 0 else min(chunk_duration, cap)

        # Translate the seconds cap into a frame cap only when the target fps
        # is known.  If it is not, `-t loaded_duration` already enforces it.
        max_frames = 0
        if effective_fps > 0:
            max_frames = max(1, int(math.ceil(loaded_duration * effective_fps)))

        frames = extract_video_segment(
            path,
            probe["width"],
            probe["height"],
            start=plan["start"],
            duration=loaded_duration,
            fps=_as_float(force_fps, 0.0),
            max_frames=max_frames,
        )

        images = _frames_to_tensor(frames)
        frame_count = int(images.shape[0])
        reported_fps = effective_fps
        if reported_fps <= 0 and frame_count > 0 and loaded_duration > 0:
            reported_fps = frame_count / loaded_duration

        # Blank frames (opt-in): pad the batch, keep reported fps based on the
        # real frames so frame_count / loaded_duration stays truthful.
        source_frame_count = frame_count
        pad_fps = reported_fps if reported_fps > 0 else source_fps
        pad_seconds = max(0.0, _as_float(blank_seconds, 0.0))
        pad_position = str(blank_position or "before").strip().lower()
        if pad_position not in ("before", "after", "both"):
            pad_position = "before"
        pad_frames = int(round(pad_seconds * pad_fps)) if pad_seconds > 0 and pad_fps > 0 else 0
        pad_before = pad_frames > 0 and pad_position in ("before", "both")
        pad_after = pad_frames > 0 and pad_position in ("after", "both")
        if pad_frames > 0:
            level = 1.0 if str(blank_color).strip().lower() == "white" else 0.0
            blank = torch.full(
                (pad_frames, images.shape[1], images.shape[2], images.shape[3]),
                level, dtype=images.dtype,
            )
            images = torch.cat(
                ([blank] if pad_before else []) + [images] + ([blank] if pad_after else []),
                dim=0,
            )
            frame_count = int(images.shape[0])

        # Audio for the same window as the frames (cap included).  A silent
        # track keeps the AUDIO socket valid for videos without an audio stream.
        audio = (extract_audio_segment(path, plan["start"], loaded_duration)
                 if probe["has_audio"] else None)
        audio_silent = audio is None
        if audio is None:
            audio = silent_audio(loaded_duration)
            audio_channels = AUDIO_CHANNELS
            audio_rate = AUDIO_SAMPLE_RATE
        else:
            audio_channels = int(audio["waveform"].shape[1])
            audio_rate = int(audio["sample_rate"])

        # Keep audio aligned with the padded frames (silence where the blanks are).
        if pad_frames > 0:
            pad_wave = silent_audio(pad_seconds, audio_rate, audio_channels)["waveform"]
            audio = {
                "waveform": torch.cat(
                    ([pad_wave] if pad_before else [])
                    + [audio["waveform"]]
                    + ([pad_wave] if pad_after else []),
                    dim=-1,
                ),
                "sample_rate": audio_rate,
            }

        info_lines = [
            f"{path.name}: {probe['duration']:.2f}s @ {source_fps:.2f}fps"
            + (f" ({probe['width']}x{probe['height']})"
               if probe["width"] and probe["height"] else ""),
        ]
        if plan["whole_video"]:
            info_lines.append(
                "Chunk: whole video" if mode == "chunk" else "Range: whole video"
            )
        elif mode == "range":
            info_lines.append(
                f"Range: {plan['start']:.2f}s-{plan['end']:.2f}s "
                f"({plan['chunk_duration']:.2f}s)"
            )
            info_lines.append(
                f"Remaining after this range: {plan['remaining']:.2f}s"
            )
        elif plan["total_chunks"] > 0:
            info_lines.append(
                f"Chunk {plan['chunk']}/{plan['total_chunks']}: "
                f"{plan['start']:.2f}s-{plan['end']:.2f}s "
                f"({plan['chunk_duration']:.2f}s)"
            )
            last = plan["last_chunk_duration"]
            if abs(last - plan["chunk_length"]) > 1e-6 and last > 0:
                info_lines.append(f"Last chunk is shorter: {last:.2f}s")
            info_lines.append(f"Remaining after this chunk: {plan['remaining']:.2f}s")
        if plan["warning"]:
            info_lines.append(f"Note: {plan['warning']}")

        if force_fps > 0:
            info_lines.append(
                f"FPS: {source_fps:.2f} -> {force_fps:.2f} "
                f"(length preserved)"
            )
        if cap > 0 and cap < chunk_duration:
            info_lines.append(
                f"Cap: {cap:.2f}s of {chunk_duration:.2f}s loaded"
            )
        info_lines.append(
            f"Loaded {source_frame_count} frame(s) = {loaded_duration:.2f}s"
            + (f" @ {reported_fps:.2f}fps" if reported_fps > 0 else "")
        )
        if pad_frames > 0:
            sides = "before+after" if pad_before and pad_after else ("before" if pad_before else "after")
            info_lines.append(
                f"Blank: {pad_frames} {blank_color} frame(s) ({pad_seconds:.2f}s) {sides}"
            )
            total_seconds = loaded_duration + pad_seconds * ((1 if pad_before else 0) + (1 if pad_after else 0))
            info_lines.append(
                f"Output {frame_count} frame(s) = {total_seconds:.2f}s"
            )
        if probe["has_audio"] and not audio_silent:
            info_lines.append(
                f"Audio: {audio_rate} Hz, {audio_channels} ch ({loaded_duration:.2f}s)"
            )
        elif probe["has_audio"]:
            info_lines.append("Audio: extraction failed - silent track generated")
        else:
            info_lines.append("Audio: none - silent track generated")
        info_text = "\n".join(info_lines)
        print(f"[NLV] {info_text.replace(chr(10), ' | ')}")

        ui_payload = {
            "video": video,
            "duration": probe["duration"],
            "source_fps": source_fps,
            "width": probe["width"],
            "height": probe["height"],
            "chunk_length": plan["chunk_length"],
            "total_chunks": plan["total_chunks"],
            "chunk": plan["chunk"],
            "whole_video": plan["whole_video"],
            "start": plan["start"],
            "end": plan["end"],
            "chunk_duration": plan["chunk_duration"],
            "last_chunk_duration": plan["last_chunk_duration"],
            "remaining": plan["remaining"],
            "selection_mode": mode,
            "range_start": plan.get("range_start", plan["start"]),
            "range_end": plan.get("range_end", plan["end"]),
            "effective_fps": reported_fps,
            "max_seconds": cap,
            "loaded_duration": loaded_duration,
            # UI label pairs frames with the source window, so report the real
            # decoded count; the padded total is separate.
            "frame_count": source_frame_count,
            "output_frame_count": frame_count,
            "has_audio": bool(probe["has_audio"]),
            "audio_silent": bool(audio_silent),
            "audio_rate": audio_rate,
            "audio_channels": audio_channels,
            "audio_duration": loaded_duration,
            "blank_seconds": pad_seconds,
            "blank_position": pad_position,
            "blank_color": str(blank_color).strip().lower(),
            "blank_frames": pad_frames,
            "source_frame_count": source_frame_count,
            "warning": plan["warning"],
            "info": info_text,
        }

        return {
            "ui": {"video_info": [ui_payload]},
            "result": (images, frame_count, float(reported_fps), info_text, audio),
        }


# ─── registrations ───────────────────────────────────────────────────────────

NODE_CLASS_MAPPINGS = {
    "NeoLoadVideoUpload": NeoLoadVideoUpload,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "NeoLoadVideoUpload": "neo - Load Video (Upload) 🎬",
}
