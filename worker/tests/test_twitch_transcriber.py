import unittest

from app.services.transcriber import (
    CHUNK_SEGMENT_SECONDS,
    MAX_GROQ_JOB_AUDIO_SECONDS,
    select_highlight_windows,
)


class TranscriberQuotaAndWindowTests(unittest.TestCase):
    def test_groq_chunk_and_job_caps_stay_under_1800s_asph_limit(self) -> None:
        self.assertLessEqual(CHUNK_SEGMENT_SECONDS, 600.0)
        self.assertLess(MAX_GROQ_JOB_AUDIO_SECONDS, 1800.0)

    def test_select_highlight_windows_non_overlapping_and_bounded(self) -> None:
        duration = 35140.0  # 9h45m Twitch VOD
        probes = [
            (800.0, 0.30),
            (850.0, 0.28),  # overlaps first window
            (13900.0, 0.24),
            (22000.0, 0.21),
            (31000.0, 0.19),
            (5000.0, 0.15),
        ]
        windows = select_highlight_windows(
            duration_seconds=duration,
            probes=probes,
            window_count=5,
            window_seconds=270.0,
        )
        self.assertEqual(len(windows), 5)
        total_audio = sum(e - s for s, e in windows)
        self.assertLess(total_audio, 1800.0)
        for i in range(len(windows)):
            s, e = windows[i]
            self.assertGreaterEqual(s, 0.0)
            self.assertLessEqual(e, duration)
            self.assertGreater(e, s)
            if i > 0:
                self.assertGreaterEqual(s, windows[i - 1][1])

    def test_select_highlight_windows_falls_back_when_no_chat(self) -> None:
        windows = select_highlight_windows(
            duration_seconds=18000.0,
            probes=[],
            window_count=5,
            window_seconds=270.0,
        )
        self.assertEqual(len(windows), 5)
        for i in range(1, len(windows)):
            self.assertGreaterEqual(windows[i][0], windows[i - 1][1])


if __name__ == "__main__":
    unittest.main()
