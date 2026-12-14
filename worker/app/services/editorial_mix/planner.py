from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

PRESET_JSON_PATH = (
    Path(__file__).resolve().parents[3]
    / "assets"
    / "presets"
    / "editorial_mix_preset.json"
)
FONTS_DIR = Path(__file__).resolve().parents[3] / "assets" / "fonts" / "editorial-mix"

VALID_LAYOUTS = frozenset({"A", "B", "C", "D", "E", "F"})
VALID_VARIANTS = frozenset({"C1", "C2", "C3", "C4"})


@lru_cache(maxsize=1)
def load_editorial_mix_preset() -> Dict[str, Any]:
    return json.loads(PRESET_JSON_PATH.read_text(encoding="utf-8"))


def _round3(val: float) -> float:
    # Match JS Math.round(val * 1000) / 1000 (half-up toward +infinity)
    return math.floor(val * 1000.0 + 0.5) / 1000.0


def clean_editorial_token(text: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9'-]+", "", text)
    return cleaned.strip("'-").lower()


@dataclass
class EditorialTimedWord:
    text: str
    start: float
    end: float

    def to_dict(self) -> Dict[str, Any]:
        return {"text": self.text, "start": self.start, "end": self.end}


@dataclass
class PhraseSceneHint:
    has_person: bool = False
    has_reliable_matte: bool = False
    face_box: Optional[Dict[str, float]] = None
    eyes_mouth_band: Optional[Dict[str, float]] = None
    empty_side: str = "left"
    is_close_up: bool = False
    matte_occlusion_ratio: Optional[float] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "hasPerson": self.has_person,
            "hasReliableMatte": self.has_reliable_matte,
            "faceBox": self.face_box,
            "eyesMouthBand": self.eyes_mouth_band,
            "emptySide": self.empty_side,
            "isCloseUp": self.is_close_up,
            "matteOcclusionRatio": self.matte_occlusion_ratio,
        }


@dataclass
class PlannedEditorialPhrase:
    index: int
    words: List[EditorialTimedWord]
    start: float
    end: float
    layout: str
    auto_layout: str
    emphasis_word_index: int
    script_variant: str
    side: str
    behind_person: bool
    scene: PhraseSceneHint = field(default_factory=PhraseSceneHint)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "index": self.index,
            "words": [w.to_dict() for w in self.words],
            "start": self.start,
            "end": self.end,
            "layout": self.layout,
            "autoLayout": self.auto_layout,
            "emphasisWordIndex": self.emphasis_word_index,
            "scriptVariant": self.script_variant,
            "side": self.side,
            "behindPerson": self.behind_person,
            "scene": self.scene.to_dict(),
        }


@dataclass
class EditorialRenderPlan:
    preset_id: str
    clip_duration: float
    shot_cuts: List[float]
    phrases: List[PlannedEditorialPhrase]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "presetId": self.preset_id,
            "clipDuration": self.clip_duration,
            "shotCuts": self.shot_cuts,
            "phrases": [p.to_dict() for p in self.phrases],
        }


def extract_editorial_clip_words(
    segments: Sequence[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
) -> List[EditorialTimedWord]:
    """
    Mirrors `web/src/lib/editorial-mix/planner.ts:extractEditorialClipWords`
    byte-for-byte.
    """
    clip_dur = max(0.1, float(clip_end) - float(clip_start))
    words: List[EditorialTimedWord] = []

    for seg in segments:
        seg_start = float(seg.get("start", 0.0))
        seg_end = float(seg.get("end", seg_start))
        if seg_end <= clip_start or seg_start >= clip_end:
            continue

        raw_words = seg.get("words")
        if isinstance(raw_words, list) and len(raw_words) > 0:
            for w in raw_words:
                w_text = str(w.get("word") or w.get("text") or "").strip()
                if not w_text:
                    continue
                ws = float(w.get("start", seg_start))
                we = float(w.get("end", ws + 0.2))
                if we <= clip_start or ws >= clip_end:
                    continue
                rel_s = max(0.0, ws - clip_start)
                rel_e = min(clip_dur, max(rel_s + 0.08, we - clip_start))
                words.append(
                    EditorialTimedWord(
                        text=w_text,
                        start=_round3(rel_s),
                        end=_round3(rel_e),
                    )
                )
            continue

        seg_text = re.sub(r"\s+", " ", str(seg.get("text", ""))).strip()
        tokens = [tok for tok in seg_text.split(" ") if tok]
        if not tokens:
            continue

        eff_start = max(clip_start, seg_start)
        eff_end = min(clip_end, max(eff_start + 0.2, seg_end))
        span = eff_end - eff_start
        weights = [len(tok) + 2 for tok in tokens]
        total_weight = float(sum(weights))
        cursor = eff_start - clip_start

        for tok, wt in zip(tokens, weights):
            w_dur = span * (wt / total_weight)
            rel_s = max(0.0, cursor)
            rel_e = min(clip_dur, max(rel_s + 0.08, cursor + w_dur))
            words.append(
                EditorialTimedWord(
                    text=tok,
                    start=_round3(rel_s),
                    end=_round3(rel_e),
                )
            )
            cursor += w_dur

    words.sort(key=lambda w: w.start)
    for i in range(len(words) - 1):
        if words[i].end > words[i + 1].start:
            words[i].end = _round3(max(words[i].start + 0.05, words[i + 1].start))

    return words


def _has_cut_between(
    shot_cuts: Sequence[float], t_a: float, t_b: float, margin: float
) -> bool:
    for cut in shot_cuts:
        if cut > t_a + margin and cut <= t_b + margin:
            return True
    return False


def _first_cut_after(
    shot_cuts: Sequence[float], t_start: float, t_end: float, margin: float
) -> Optional[float]:
    for cut in shot_cuts:
        if cut > t_start + margin and cut < t_end:
            return cut
    return None


def group_editorial_words(
    words: Sequence[EditorialTimedWord],
    preset: Optional[Dict[str, Any]] = None,
    shot_cuts: Sequence[float] = (),
) -> List[List[EditorialTimedWord]]:
    cfg = preset or load_editorial_mix_preset()
    strong_set = set(cfg["rules"]["strongKeywords"])
    stop_set = set(cfg["rules"]["stopwords"])
    max_words = int(cfg["timing"]["maxWordsPerPhrase"])
    max_chars = int(cfg["timing"]["maxCharsPerPhrase"])
    pause_split = float(cfg["timing"]["pauseSplitSec"])
    cut_margin = float(cfg["timing"]["shotCutSnapMarginSec"])
    min_kw_chars = int(cfg["rules"]["minSingleKeywordChars"])

    groups: List[List[EditorialTimedWord]] = []
    current: List[EditorialTimedWord] = []
    current_chars = 0

    for w in words:
        word_len = len(w.text)
        starts_new = False

        if current:
            prev = current[-1]
            gap = w.start - prev.end
            prev_sentence_end = bool(re.search(r"[.!?]$", prev.text))
            prev_clause_end = bool(re.search(r"[,;:]$", prev.text))
            cut_occurred = _has_cut_between(shot_cuts, prev.start, w.start, cut_margin)

            clean_curr = clean_editorial_token(w.text)
            is_strong_curr = clean_curr in strong_set and len(clean_curr) >= min_kw_chars

            prev_clean_0 = clean_editorial_token(current[0].text)
            prev_was_standalone_strong = (
                len(current) == 1
                and prev_clean_0 in strong_set
                and len(prev_clean_0) >= min_kw_chars
            )

            lead_in_extra = {"always", "never", "still", "only", "even"}
            current_has_content = any(
                len(clean_editorial_token(cw.text)) > 4
                and clean_editorial_token(cw.text) not in stop_set
                and clean_editorial_token(cw.text) not in lead_in_extra
                for cw in current
            )
            current_all_lead_in = (
                len(current) <= 3
                and not current_has_content
                and all(
                    (clean_editorial_token(cw.text) in stop_set)
                    or len(clean_editorial_token(cw.text)) <= 6
                    for cw in current
                )
            )

            if (
                cut_occurred
                or prev_sentence_end
                or gap > pause_split
                or len(current) >= max_words
                or current_chars + 1 + word_len > max_chars
                or (prev_clause_end and len(current) >= 2)
                or prev_was_standalone_strong
                or (is_strong_curr and len(current) >= 2 and not current_all_lead_in)
            ):
                starts_new = True

        if starts_new:
            groups.append(current)
            current = [w]
            current_chars = word_len
        else:
            current.append(w)
            current_chars += word_len + (1 if len(current) > 1 else 0)

    if current:
        groups.append(current)

    return groups


def pick_editorial_emphasis_index(
    words: Sequence[EditorialTimedWord],
    preset: Optional[Dict[str, Any]] = None,
) -> int:
    cfg = preset or load_editorial_mix_preset()
    strong_set = set(cfg["rules"]["strongKeywords"])
    emotional_set = set(cfg["rules"]["emotionalWords"])
    stop_set = set(cfg["rules"]["stopwords"])

    best_idx = max(0, len(words) - 1)
    best_score = -1

    for idx, w in enumerate(words):
        clean = clean_editorial_token(w.text)
        if clean in strong_set:
            score = 120 + len(clean)
        elif clean in emotional_set:
            score = 95 + len(clean)
        elif clean and clean not in stop_set:
            score = 40 + min(len(clean), 16)
        else:
            score = len(clean)
        if score >= best_score:
            best_score = score
            best_idx = idx

    return best_idx


def _is_matte_readable_for_layout(
    layout: str, scene: PhraseSceneHint, cfg: Dict[str, Any]
) -> bool:
    if not scene.has_reliable_matte or not scene.has_person:
        return False
    occ = scene.matte_occlusion_ratio
    if occ is not None and math.isfinite(occ):
        spec = cfg["layouts"][layout]
        if occ < float(spec["minMatteCoverageRatio"]) or occ > float(
            spec["maxMatteOcclusionRatio"]
        ):
            return False
    return True


def _parse_scene_hint(
    raw: Optional[Any], default_has_matte: bool
) -> PhraseSceneHint:
    if isinstance(raw, PhraseSceneHint):
        return raw
    if isinstance(raw, dict):
        return PhraseSceneHint(
            has_person=bool(raw.get("hasPerson", default_has_matte)),
            has_reliable_matte=bool(raw.get("hasReliableMatte", default_has_matte)),
            face_box=raw.get("faceBox"),
            eyes_mouth_band=raw.get("eyesMouthBand"),
            empty_side=str(raw.get("emptySide") or "left"),
            is_close_up=bool(raw.get("isCloseUp", False)),
            matte_occlusion_ratio=raw.get("matteOcclusionRatio"),
        )
    return PhraseSceneHint(
        has_person=default_has_matte,
        has_reliable_matte=default_has_matte,
        empty_side="left",
    )


def plan_editorial_mix_phrases(
    words: Sequence[EditorialTimedWord],
    *,
    preset: Optional[Dict[str, Any]] = None,
    clip_duration: Optional[float] = None,
    shot_cuts: Sequence[float] = (),
    scene_hints_by_phrase: Optional[Sequence[Any]] = None,
    default_has_person_matte: bool = False,
    overrides: Optional[Dict[str, Any]] = None,
) -> EditorialRenderPlan:
    """
    Deterministic phrase & layout planner matching
    `web/src/lib/editorial-mix/planner.ts:planEditorialMixPhrases` identically.
    """
    cfg = preset or load_editorial_mix_preset()
    sorted_cuts = sorted(float(c) for c in shot_cuts)
    groups = group_editorial_words(words, cfg, sorted_cuts)

    inferred_dur = (
        words[-1].end + float(cfg["timing"]["phraseTailHoldSec"]) if words else 0.0
    )
    resolved_dur = _round3(max(inferred_dur, float(clip_duration or 0.0)))

    strong_set = set(cfg["rules"]["strongKeywords"])
    emotional_set = set(cfg["rules"]["emotionalWords"])
    stop_set = set(cfg["rules"]["stopwords"])

    overrides_map: Dict[str, Any] = {}
    if isinstance(overrides, dict):
        raw_phrases = overrides.get("phrases")
        if isinstance(raw_phrases, dict):
            overrides_map = raw_phrases

    layout_counts: Dict[str, int] = {k: 0 for k in ("A", "B", "C", "D", "E", "F")}
    last_layout: Optional[str] = None
    consecutive_same = 0
    last_behind_time = -999.0
    next_behind_choice = "E"
    two_line_c_index = 0
    two_line_variants = ("C2", "C3", "C4")

    phrases: List[PlannedEditorialPhrase] = []
    total_phrases = len(groups)

    for i, group in enumerate(groups):
        p_start = _round3(group[0].start)
        p_end = group[-1].end + float(cfg["timing"]["phraseTailHoldSec"])

        if i + 1 < total_phrases:
            next_start = groups[i + 1][0].start
            p_end = min(p_end, next_start)

        cut_before_end = _first_cut_after(
            sorted_cuts, p_start, p_end, float(cfg["timing"]["shotCutSnapMarginSec"])
        )
        if cut_before_end is not None:
            p_end = min(p_end, cut_before_end)

        if resolved_dur > 0:
            p_end = min(p_end, resolved_dur)
        p_end = _round3(max(group[-1].start + 0.08, p_end))

        raw_hint = (
            scene_hints_by_phrase[i]
            if scene_hints_by_phrase and i < len(scene_hints_by_phrase)
            else None
        )
        scene = _parse_scene_hint(raw_hint, default_has_person_matte)

        auto_emphasis_idx = pick_editorial_emphasis_index(group, cfg)
        emphasis_clean = clean_editorial_token(group[auto_emphasis_idx].text)
        has_strong_keyword = (emphasis_clean in strong_set) or (
            emphasis_clean not in stop_set and len(emphasis_clean) >= 8
        )
        has_emotional_word = any(
            clean_editorial_token(w.text) in emotional_set for w in group
        )

        avg_word_dur = sum(max(0.05, w.end - w.start) for w in group) / max(
            1, len(group)
        )
        is_fast_punchy = (
            avg_word_dur <= float(cfg["timing"]["fastSpeechMaxAvgWordSec"])
            and len(group) <= 3
        )

        is_closing_phrase = (
            layout_counts["F"] == 0
            and total_phrases >= 4
            and len(group) >= 3
            and (
                i == total_phrases - 1
                or (i == total_phrases - 2 and len(groups[total_phrases - 1]) <= 2)
            )
            and (
                resolved_dur <= 0
                or (resolved_dur - p_start) <= float(cfg["rules"]["closingWindowSec"])
            )
        )

        can_behind_now = (
            i > 0
            and (p_start - last_behind_time)
            >= float(cfg["rules"]["behindPersonCooldownSec"])
            and has_strong_keyword
            and scene.has_reliable_matte
            and scene.has_person
        )

        can_lead_in_giant = (
            2 <= len(group) <= 4 and auto_emphasis_idx == len(group) - 1
        )

        auto_layout = "A"
        if i == 0:
            auto_layout = "A"
        elif is_closing_phrase and last_layout != "F":
            auto_layout = "F"
        elif (
            can_behind_now
            and len(group) == 1
            and _is_matte_readable_for_layout(next_behind_choice, scene, cfg)
        ):
            auto_layout = next_behind_choice
        elif (
            can_behind_now
            and can_lead_in_giant
            and _is_matte_readable_for_layout("D", scene, cfg)
        ):
            auto_layout = "D"
        else:
            assigned_so_far = max(1, i)
            ratio_a = layout_counts["A"] / assigned_so_far
            must_switch_from_a = (
                last_layout == "A"
                and consecutive_same >= int(cfg["rules"]["maxConsecutiveSameLayout"])
            )
            prefer_anchor_a = (
                last_layout != "A"
                and ratio_a < float(cfg["rules"]["defaultLayoutRatio"]) - 0.04
            )

            if prefer_anchor_a and not has_emotional_word and not is_fast_punchy:
                auto_layout = "A"
            elif (
                last_layout != "C"
                and 2 <= len(group) <= 3
                and (has_emotional_word or scene.is_close_up or must_switch_from_a)
            ):
                auto_layout = "C"
            elif (
                last_layout != "B"
                and len(group) <= 3
                and (
                    is_fast_punchy
                    or must_switch_from_a
                    or (len(group) == 1 and has_emotional_word)
                )
            ):
                auto_layout = "B"
            elif must_switch_from_a:
                auto_layout = "C" if 2 <= len(group) <= 3 else "B"
            else:
                auto_layout = "A"

        ov = overrides_map.get(str(i))
        ov_dict = ov if isinstance(ov, dict) else {}

        final_layout = auto_layout
        ov_layout = ov_dict.get("layout")
        if (
            isinstance(ov_layout, str)
            and ov_layout != "auto"
            and ov_layout in VALID_LAYOUTS
        ):
            final_layout = ov_layout

        final_emphasis_idx = auto_emphasis_idx
        ov_emp = ov_dict.get("emphasisWordIndex")
        if isinstance(ov_emp, int) and not isinstance(ov_emp, bool):
            if 0 <= ov_emp < len(group):
                final_emphasis_idx = ov_emp

        ov_var = ov_dict.get("scriptVariant")
        if isinstance(ov_var, str) and ov_var in VALID_VARIANTS:
            script_variant = ov_var
        elif len(group) >= 3:
            script_variant = "C1"
        else:
            script_variant = two_line_variants[two_line_c_index % len(two_line_variants)]
            if final_layout == "C":
                two_line_c_index += 1

        ov_side = ov_dict.get("side")
        side = ov_side if ov_side in ("left", "right") else scene.empty_side

        layout_counts[final_layout] += 1
        if final_layout == last_layout:
            consecutive_same += 1
        else:
            last_layout = final_layout
            consecutive_same = 1
        if final_layout in ("D", "E"):
            last_behind_time = p_start
            next_behind_choice = "D" if final_layout == "E" else "E"

        phrases.append(
            PlannedEditorialPhrase(
                index=i,
                words=list(group),
                start=p_start,
                end=p_end,
                layout=final_layout,
                auto_layout=auto_layout,
                emphasis_word_index=final_emphasis_idx,
                script_variant=script_variant,
                side=side,
                behind_person=final_layout in ("D", "E"),
                scene=scene,
            )
        )

    return EditorialRenderPlan(
        preset_id="editorial_mix",
        clip_duration=resolved_dur,
        shot_cuts=[_round3(c) for c in sorted_cuts],
        phrases=phrases,
    )
