import json
from pathlib import Path

import numpy as np
import onnxruntime


class Haas:
    def __init__(self, folder: Path, threads: int, mode: str = "intended"):
        self.settings = json.loads((folder / "config.json").read_text())
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        load = lambda name: onnxruntime.InferenceSession(
            folder / f"{name}.onnx", options, providers=["CPUExecutionProvider"]
        )
        self.encoder, self.decoder = load("encoder"), load("decoder_step")
        mel = self.settings["mel"]
        self.filters = np.fromfile(folder / "mel_filterbank.f32", "<f4").reshape(mel["n_mels"], -1)
        window = np.fromfile(folder / "mel_window.f32", "<f4")
        side = (mel["n_fft"] - len(window)) // 2
        self.window = np.pad(window, (side, mel["n_fft"] - len(window) - side))
        self.words = json.loads((folder / "vocab.json").read_text())
        self.mode = np.array([self.settings["modes"].index(mode)], np.int32)

    def features(self, sound: np.ndarray) -> np.ndarray:
        mel = self.settings["mel"]
        lifted = np.append(sound[:1], sound[1:] - mel["preemph"] * sound[:-1])
        padded = np.pad(lifted, mel["n_fft"] // 2)
        frames = np.lib.stride_tricks.sliding_window_view(padded, mel["n_fft"])[:: mel["hop"]]
        power = np.abs(np.fft.rfft(frames * self.window)) ** 2
        logs = np.log(self.filters @ power.T + mel["log_guard"])[:, : len(sound) // mel["hop"]]
        spread = logs.std(axis=1, ddof=1, keepdims=True) + mel["std_eps"]
        return ((logs - logs.mean(axis=1, keepdims=True)) / spread).astype(np.float32)[None]

    def transcribe(self, sound: np.ndarray) -> str:
        encoded, length = self.encoder.run(
            None,
            {
                "mel": self.features(sound),
                "speaker_embedding": np.zeros(
                    (1, self.settings["speaker_embedding_dim"]), np.float32
                ),
                "speaker_weight": np.zeros(1, np.float32),
            },
        )
        blank = self.settings["blank_id"]
        state = np.zeros((1, self.settings["state_size"]), np.float32)
        label, place, here, said = blank, 0, 0, []
        while place < int(length[0]):
            _, following, token, skip, _ = self.decoder.run(
                None,
                {
                    "label": np.array([label], np.int32),
                    "decoder_state": state,
                    "mode": self.mode,
                    "encoded_projected": encoded[0, place : place + 1],
                },
            )
            token, step = int(token[0]), self.settings["durations"][int(skip[0])]
            if token != blank:
                said.append(token)
                label, state, here = token, following, here + 1
            if token == blank or here >= self.settings["max_symbols"]:
                step = max(step, 1)
            if step:
                place, here = place + step, 0
        return "".join(self.words[token] for token in said).replace("▁", "")
