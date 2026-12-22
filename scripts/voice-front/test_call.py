import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from call import MIC_RATE, Microphone, Player, loud_spans
from speech import with_pauses

RATE = 48000


def tone(seconds, rate=RATE):
    return (np.sin(np.arange(int(seconds * rate)) * 0.05) * 9000).astype(np.int16)


class PlayerTest(unittest.TestCase):
    def test_sound_is_heard_when_it_would_leave_the_speaker_not_when_it_arrived(self):
        player = Player(RATE, 0.1)
        player.add(1.0, tone(0.5))
        player.add(1.1, tone(0.5))
        spans = loud_spans(player.render(4.0), RATE, -45, 0.1)
        self.assertEqual(spans, [(1.1, 2.1)])

    def test_a_cut_drops_everything_still_waiting(self):
        player = Player(RATE, 0.0)
        player.add(1.0, tone(1.0))
        player.add(1.2, tone(5.0))
        player.cut(1.5)
        self.assertEqual(player.queued(1.5), 0.0)
        self.assertEqual(loud_spans(player.render(8.0), RATE, -45, 0.1), [(1.0, 1.5)])

    def test_silence_at_the_start_of_an_answer_is_not_an_answer(self):
        player = Player(RATE, 0.0)
        player.add(1.0, np.concatenate([np.zeros(RATE // 2, np.int16), tone(0.5)]))
        self.assertEqual(loud_spans(player.render(3.0), RATE, -45, 0.1), [(1.5, 2.0)])


class MicrophoneTest(unittest.TestCase):
    def test_room_noise_alone_is_not_speech(self):
        mic = Microphone(-62, 1)
        for _ in range(50):
            mic.frame()
        self.assertEqual(loud_spans(np.concatenate(mic.track), MIC_RATE, -45, 0.1), [])


class PauseTest(unittest.TestCase):
    def test_a_pause_is_exactly_as_long_as_asked(self):
        part = tone(0.5, MIC_RATE)
        spans = loud_spans(with_pauses([part, part], 0.6), MIC_RATE, -45, 0.1)
        self.assertEqual(spans, [(0.0, 0.5), (1.1, 1.6)])


if __name__ == "__main__":
    unittest.main()
