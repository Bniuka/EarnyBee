"""
Viral Pro End-to-End Video + Audio Compositing Pipeline:
  1. Runs the AI Viral Director (`direct_viral_pro_edit`) over the reframed vertical base video.
  2. Resolves Viral Pro mood music (custom `Music/viral_pro/<mood>/` -> `Music/<category>/` -> built-in viral beat)
     and renders the sample-accurate 14-sound SFX master stem (`sfx_master.wav`).
  3. Streams Viral Pro composited RGB24 frames into FFmpeg alongside the dynamic multi-layer audio mix
     (normalized speaker voice + viral music bed with automatic +5.5 dB signature outro beat-drop swell
     + sample-accurate viral SFX stem + optional watermark/banner ASS overlays).
"""

from __future__ import annotations

import gc
import logging
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

import cv2

from app.config import Settings
from app.services.viral_pro.audio_fx import (
    build_viral_sfx_stem_wav,
    resolve_viral_pro_music_track,
)
from app.services.viral_pro.director import direct_viral_pro_edit
from app.services.viral_pro.renderer import ViralProRenderer
from app.services.viral_pro.types import ViralProEditPlan

logger = logging.getLogger(__name__)
_VIRAL_MUSIC_LOCK = threading.Lock()


def _build_viral_music_filter_with_outro_swell(
    *,
    music_idx: int,
    total_dur: float,
    base_vol: float,
    track_dur: Optional[float],
    outro_start: Optional[float],
    fade_out_dur: float = 0.75,
) -> tuple[bool, str]:
    """
    Builds an FFmpeg audio filter for `[vp_music]` that plays smoothly at `base_vol`
    during dialogue and AUTOMATICALLY SWELLS UP (+5.5 dB / ~1.88x) during the
    signature Viral Pro outro beat drop before gliding to a silky cosine fade-out!
    """
    eff_fade_in = min(0.85, max(0.20, total_dur * 0.08))
    eff_fade_out = min(fade_out_dur, max(0.35, total_dur * 0.14))
    fade_out_start = max(eff_fade_in + 0.1, total_dur - eff_fade_out)

    # Dynamic volume expression: swells up smoothly over 0.25s right at outro_start!
    if outro_start is not None and 1.0 < outro_start < total_dur - 0.5:
        swell_vol = min(0.88, round(base_vol * 1.88, 3))
        vol_expr = (
            f"volume='if(lt(t,{outro_start:.3f}),{base_vol:.3f},"
            f"min({swell_vol:.3f},{base_vol:.3f}+({swell_vol - base_vol:.3f})*(t-{outro_start:.3f})/0.25))':eval=frame"
        )
    else:
        vol_expr = f"volume={base_vol:.3f}"

    use_stream_loop = not track_dur or track_dur < total_dur - 0.5
    chain = (
        f"[{music_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
        f"asetpts=PTS-STARTPTS,"
        f"atrim=0:{total_dur:.3f},asetpts=PTS-STARTPTS,"
        f"{vol_expr},"
        f"afade=t=in:st=0:d={eff_fade_in:.3f}:curve=qsin,"
        f"afade=t=out:st={fade_out_start:.3f}:d={eff_fade_out:.3f}:curve=qsin[vp_music]"
    )
    return use_stream_loop, chain


def render_viral_pro_over_video(
    *,
    base_video_path: Path,
    output_video_path: Path,
    ffmpeg_bin: str,
    settings: Settings,
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    category: Optional[str] = None,
    hook_title: Optional[str] = None,
    narrator_offset: float = 0.0,
    music_enabled: bool = True,
    music_volume_percent: Optional[int] = None,
    used_music_counts: Optional[Dict[str, int]] = None,
    extra_video_vf: Optional[str] = None,
    ffmpeg_preset: str = "veryfast",
    ffmpeg_crf: int = 21,
    max_bitrate: str = "4500k",
    buf_size: str = "9000k",
    ffmpeg_threads: int = 0,
    base_already_graded: bool = False,
    progress_callback: Optional[Callable[[float], None]] = None,
) -> ViralProEditPlan:
    """
    Runs the complete Viral Pro visual + audio compositing pass over `base_video_path`
    (which already contains reframed vertical video + normalized voice / optional narrator)
    and writes the final viral Short to `output_video_path`.
    """
    cap = cv2.VideoCapture(str(base_video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open base video for Viral Pro: {base_video_path}")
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

    # 1. Direct the Viral Pro edit plan (Gemini AI Director + deterministic fallback)
    plan = direct_viral_pro_edit(
        base_video_path=base_video_path,
        ffmpeg_bin=ffmpeg_bin,
        segments=segments,
        clip_start=clip_start,
        clip_end=clip_end,
        clip_duration=video_dur,
        category=category,
        hook_title=hook_title,
        settings=settings,
        narrator_offset=narrator_offset,
    )

    # 2. Resolve Viral Pro mood music + render sample-accurate 14-sound SFX master stem
    with _VIRAL_MUSIC_LOCK:
        music_path, music_dur, base_music_vol = resolve_viral_pro_music_track(
            mood=plan.mood,
            category=category,
            clip_duration_seconds=video_dur,
            music_enabled=music_enabled,
            music_volume_percent=music_volume_percent,
            used_music_counts=used_music_counts,
        )

    sfx_stem_path = output_video_path.with_name(f"{output_video_path.stem}.vpsfx.wav")
    built_sfx_path = build_viral_sfx_stem_wav(
        sfx_cues=plan.sfx_cues,
        total_duration=video_dur,
        output_wav_path=sfx_stem_path,
        ffmpeg_bin=ffmpeg_bin,
    )

    # 3. Initialize deterministic Viral Pro VFX/Caption/Emoji/Gradient compositor
    renderer = ViralProRenderer(
        width=width,
        height=height,
        plan=plan,
        fps=fps,
        apply_base_color_grade=not base_already_graded,
    )
    if progress_callback is not None:
        try:
            progress_callback(0.15)
        except Exception:
            pass

    # 4. Build FFmpeg pipe command:
    #    Input 0: piped RGB24 Viral Pro video frames
    #    Input 1: base_video_path (original voice / narrator audio stream)
    #    Input 2 (opt): Viral Pro mood music track
    #    Input 3 (opt): Sample-accurate Viral Pro SFX master stem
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
        "-i",
        str(base_video_path),
    ]

    next_idx = 2
    music_idx: Optional[int] = None
    sfx_idx: Optional[int] = None
    music_filter = ""

    if music_path and music_path.exists() and base_music_vol > 0.0:
        music_idx = next_idx
        next_idx += 1
        use_loop, music_filter = _build_viral_music_filter_with_outro_swell(
            music_idx=music_idx,
            total_dur=video_dur,
            base_vol=base_music_vol,
            track_dur=music_dur,
            outro_start=plan.outro.start_time if plan.outro else None,
        )
        if use_loop:
            cmd += ["-stream_loop", "-1", "-i", str(music_path)]
        else:
            cmd += ["-i", str(music_path)]

    if built_sfx_path and built_sfx_path.exists():
        sfx_idx = next_idx
        next_idx += 1
        cmd += ["-i", str(built_sfx_path)]

    # Build audio filter_complex: gently dip speech during final outro freeze so the music drop hits hard!
    fc_parts: List[str] = []
    if plan.outro and plan.outro.start_time > 1.0:
        os_t = plan.outro.start_time
        voice_vol_expr = (
            f"volume='if(lt(t,{os_t:.3f}),1.0,"
            f"max(0.18,1.0-0.82*(t-{os_t:.3f})/0.35))':eval=frame"
        )
    else:
        voice_vol_expr = "volume=1.0"

    fc_parts.append(
        f"[1:a]aformat=sample_rates=44100:channel_layouts=stereo,{voice_vol_expr}[vp_voice]"
    )
    mix_inputs = ["[vp_voice]"]
    if music_idx is not None:
        fc_parts.append(music_filter)
        mix_inputs.append("[vp_music]")
    if sfx_idx is not None:
        fc_parts.append(
            f"[{sfx_idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,"
            f"atrim=0:{video_dur:.3f},asetpts=PTS-STARTPTS,volume=0.92[vp_sfx]"
        )
        mix_inputs.append("[vp_sfx]")

    if len(mix_inputs) > 1:
        fc_parts.append(
            f"{''.join(mix_inputs)}amix=inputs={len(mix_inputs)}:duration=first:"
            f"dropout_transition=0:normalize=0,alimiter=limit=0.96[aout]"
        )
    else:
        fc_parts.append("[vp_voice]alimiter=limit=0.96[aout]")

    # Optional aux video overlays (watermark / hook banner ASS if enabled)
    if extra_video_vf:
        fc_parts.append(f"[0:v]{extra_video_vf}[vout]")
        v_map = "[vout]"
    else:
        v_map = "0:v:0"

    cmd += [
        "-filter_complex",
        ";".join(fc_parts),
        "-map",
        v_map,
        "-map",
        "[aout]",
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
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        "-shortest",
        str(output_video_path),
    ]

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
        raise RuntimeError(f"Could not reopen base video for Viral Pro: {base_video_path}")

    frame_idx = 0
    expected_frames = max(1, total_frames or int(round(video_dur * fps)))
    last_reported_bucket = 0
    try:
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            if bgr.shape[1] != width or bgr.shape[0] != height:
                bgr = cv2.resize(bgr, (width, height), interpolation=cv2.INTER_LINEAR)
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            t_sec = frame_idx / fps
            composited = renderer.render_frame(rgb, t_sec)
            proc.stdin.write(composited.tobytes())
            frame_idx += 1
            if progress_callback is not None:
                bucket = int((frame_idx / expected_frames) * 5)  # 5 live updates per clip (20%, 40%, 60%, 80%, 100%)
                if bucket > last_reported_bucket and bucket <= 5:
                    last_reported_bucket = bucket
                    try:
                        progress_callback(min(0.98, 0.15 + 0.80 * (frame_idx / expected_frames)))
                    except Exception:
                        pass
    except BrokenPipeError:
        pass
    except Exception:
        try:
            proc.kill()
            proc.wait(timeout=5)
        except Exception:
            pass
        stderr_file.close()
        raise
    finally:
        cap.release()
        try:
            proc.stdin.close()
        except Exception:
            pass

    try:
        ret = proc.wait(timeout=240)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        stderr_file.close()
        raise RuntimeError("Viral Pro FFmpeg render timed out after 240s")

    stderr_file.seek(0)
    stderr_text = stderr_file.read().decode("utf-8", errors="replace")
    stderr_file.close()

    del renderer
    gc.collect()

    try:
        sfx_stem_path.unlink(missing_ok=True)
    except OSError:
        pass

    if ret != 0:
        tail = "\n".join(stderr_text.splitlines()[-20:])
        raise RuntimeError(f"Viral Pro FFmpeg render failed (exit {ret}):\n{tail}")

    return plan
