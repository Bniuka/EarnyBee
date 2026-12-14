from __future__ import annotations

import logging
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import cv2
import numpy as np

from app.services.editorial_mix.matting import (
    RvmPersonMatteEngine,
    analyze_video_scene_for_editorial,
)
from app.services.editorial_mix.planner import (
    EditorialRenderPlan,
    EditorialTimedWord,
    extract_editorial_clip_words,
    load_editorial_mix_preset,
    plan_editorial_mix_phrases,
)
from app.services.editorial_mix.renderer import EditorialMixRenderer

logger = logging.getLogger(__name__)


def _collect_matte_windows(
    plan: EditorialRenderPlan,
    fps: float,
    total_frames: int,
    warmup_frames: int = 5,
) -> Tuple[Set[int], Set[int]]:
    """
    Returns `(needed_matte_frames, active_matte_frames)`:
      - `active_matte_frames`: frame indices where a behind-person (D/E) phrase is live.
      - `needed_matte_frames`: active frames PLUS `warmup_frames` preceding each window
        so RVM's recurrent hidden state locks in smoothly before frame 0 of the phrase.
    """
    active: Set[int] = set()
    needed: Set[int] = set()
    for p in plan.phrases:
        if not p.behind_person:
            continue
        f_start = max(0, int(p.start * fps))
        f_end = min(total_frames, int(p.end * fps) + 1)
        for fi in range(f_start, f_end):
            active.add(fi)
            needed.add(fi)
        for wi in range(max(0, f_start - warmup_frames), f_start):
            needed.add(wi)
    return needed, active


def render_editorial_mix_over_video(
    *,
    base_video_path: Path,
    output_video_path: Path,
    ffmpeg_bin: str,
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    caption_overrides: Optional[Dict[str, Any]] = None,
    narrator_offset: float = 0.0,
    banner_end_time: float = 0.0,
    banner_bottom_y: int = 0,
    extra_ffmpeg_inputs: Optional[List[str]] = None,
    extra_filter_complex: Optional[str] = None,
    extra_video_vf: Optional[str] = None,
    map_audio_label: Optional[str] = None,
    copy_base_audio: bool = True,
    audio_codec: str = "aac",
    ffmpeg_preset: str = "veryfast",
    ffmpeg_crf: int = 20,
    max_bitrate: str = "4500k",
    buf_size: str = "9000k",
    ffmpeg_threads: int = 0,
) -> EditorialRenderPlan:
    """
    Deterministically renders Editorial Mix captions directly onto `base_video_path`
    (works for BOTH 16:9 and 9:16 clips), streaming raw RGB24 frames into FFmpeg
    to produce `output_video_path`.

    Returns the finalized `EditorialRenderPlan` used to render every frame.
    """
    preset = load_editorial_mix_preset()

    cap = cv2.VideoCapture(str(base_video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open base video for Editorial Mix: {base_video_path}")

    try:
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        if fps <= 1.0 or fps > 120.0:
            fps = 30.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        video_dur = total_frames / fps if total_frames > 0 else max(0.5, clip_end - clip_start)
    finally:
        cap.release()

    # 1. Extract clip-relative timed words (shifted past narrator pre-roll if active)
    raw_words = extract_editorial_clip_words(segments, clip_start, clip_end)
    if narrator_offset > 0.0:
        words = [
            EditorialTimedWord(
                text=w.text,
                start=round(w.start + narrator_offset, 3),
                end=round(w.end + narrator_offset, 3),
            )
            for w in raw_words
        ]
    else:
        words = raw_words

    # 2. Analyze base video for shot cuts, face boxes, eyes/mouth bands & RVM matte viability
    shot_cuts, scene_hints = analyze_video_scene_for_editorial(
        base_video_path,
        words,
        preset=preset,
        sample_fps=4.0,
        enable_matte_probe=True,
        time_offset_seconds=narrator_offset,
    )

    # 3. Build deterministic layout plan (identical to TypeScript planner!)
    plan = plan_editorial_mix_phrases(
        words,
        preset=preset,
        clip_duration=video_dur,
        shot_cuts=shot_cuts,
        scene_hints_by_phrase=scene_hints,
        default_has_person_matte=False,
        overrides=caption_overrides,
    )

    # 4. Initialize deterministic renderer (loads & validates all 8 bundled fonts upfront)
    renderer = EditorialMixRenderer(
        width=width,
        height=height,
        plan=plan,
        preset=preset,
        banner_end_time=banner_end_time,
        banner_bottom_y=banner_bottom_y,
    )

    needed_matte_frames, active_matte_frames = _collect_matte_windows(
        plan, fps, max(total_frames, int(video_dur * fps) + 10)
    )
    cut_frames = {int(round(c * fps)) for c in plan.shot_cuts}
    matte_engine = RvmPersonMatteEngine() if needed_matte_frames else None

    # 5. Launch FFmpeg encoder reading piped raw RGB24 frames on input 0
    output_video_path.parent.mkdir(parents=True, exist_ok=True)
    cmd: List[str] = [
        ffmpeg_bin,
        "-y",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{width}x{height}",
        "-r",
        f"{fps:.6f}",
        "-i",
        "pipe:0",
    ]

    if extra_ffmpeg_inputs:
        cmd.extend(extra_ffmpeg_inputs)
    elif copy_base_audio:
        cmd += ["-i", str(base_video_path)]

    if extra_filter_complex:
        cmd += ["-filter_complex", extra_filter_complex]
        cmd += ["-map", "[vout]"]
        if map_audio_label:
            cmd += ["-map", map_audio_label]
    else:
        if extra_video_vf:
            cmd += ["-vf", extra_video_vf]
        cmd += ["-map", "0:v:0"]
        if copy_base_audio:
            cmd += ["-map", "1:a?"]

    cmd += [
        "-c:v",
        "libx264",
        "-preset",
        ffmpeg_preset,
        "-crf",
        str(ffmpeg_crf),
        "-maxrate",
        max_bitrate,
        "-bufsize",
        buf_size,
        "-threads",
        str(max(0, int(ffmpeg_threads))),
        "-pix_fmt",
        "yuv420p",
    ]

    if map_audio_label or copy_base_audio:
        if audio_codec == "copy":
            cmd += ["-c:a", "copy"]
        else:
            cmd += ["-c:a", "aac", "-b:a", "128k", "-ac", "2"]

    cmd += ["-movflags", "+faststart", "-shortest", str(output_video_path)]

    stderr_file = tempfile.TemporaryFile()
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=stderr_file,
    )
    assert proc.stdin is not None

    cap = cv2.VideoCapture(str(base_video_path))
    if not cap.isOpened():
        proc.kill()
        stderr_file.close()
        raise RuntimeError(f"Could not reopen base video: {base_video_path}")

    frame_idx = 0
    last_matte_frame = -999
    try:
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            if bgr.shape[1] != width or bgr.shape[0] != height:
                bgr = cv2.resize(bgr, (width, height), interpolation=cv2.INTER_LINEAR)
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            t_sec = frame_idx / fps

            matte_alpha: Optional[np.ndarray] = None
            if (
                matte_engine is not None
                and matte_engine.available
                and frame_idx in needed_matte_frames
            ):
                if frame_idx != last_matte_frame + 1 or frame_idx in cut_frames:
                    matte_engine.reset()
                pred = matte_engine.predict_alpha(rgb)
                last_matte_frame = frame_idx
                if frame_idx in active_matte_frames:
                    is_rel, _ = matte_engine.assess_matte_reliability(pred)
                    if is_rel:
                        matte_alpha = pred

            rendered_rgb = renderer.render_frame(rgb, t_sec, matte_alpha=matte_alpha)
            proc.stdin.write(np.ascontiguousarray(rendered_rgb).tobytes())
            frame_idx += 1
    finally:
        cap.release()
        try:
            proc.stdin.close()
        except Exception:
            pass

    ret = proc.wait()
    stderr_file.seek(0)
    stderr_bytes = stderr_file.read()
    stderr_file.close()
    if ret != 0:
        stderr_tail = "\n".join(stderr_bytes.decode("utf-8", errors="ignore").splitlines()[-15:])
        raise RuntimeError(f"FFmpeg Editorial Mix encode failed (exit {ret}):\n{stderr_tail}")

    logger.info(
        "Rendered Editorial Mix clip %dx%d (%d frames, %d phrases, %d shot cuts)",
        width,
        height,
        frame_idx,
        len(plan.phrases),
        len(plan.shot_cuts),
    )
    return plan
