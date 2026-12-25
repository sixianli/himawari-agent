import math
from pathlib import Path

import irodori_tts.checkpoint
import irodori_tts.generation
import numpy as np
import torch
from irodori_tts.inference_runtime import InferenceRuntime, RuntimeKey, SamplingRequest

STEPS = 4
SEED = 402


class FewStepModel(irodori_tts.checkpoint.TextToLatentRFDiT):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        out = self.out_proj
        self.out_proj = torch.nn.Linear(out.in_features, STEPS * out.out_features)


def schedule() -> torch.Tensor:
    grid = torch.cos(torch.arange(129, dtype=torch.float64) * math.pi / 256)
    grid[0], grid[-1] = 1.0, 0.0
    return grid.float()[:: 128 // STEPS]


@torch.inference_mode()
def sample(model, conditions, latent_mask, *, initial_noise, use_context_kv_cache=True, **_):
    sound = initial_noise.float()
    context = model.project_context(conditions) if use_context_kv_cache else None
    times = schedule().to(sound.device)
    for step in range(STEPS):
        now = times[step].expand(sound.shape[0]).to(model.dtype)
        out = model.velocity(
            sound.to(model.dtype), now, conditions, latent_mask, context_kv=context
        )
        heads = out.reshape(*sound.shape[:2], STEPS, sound.shape[2])
        sound = sound + (times[step + 1] - times[step]) * heads[:, :, step].float()
    return sound.to(model.dtype)


def irodori(voice: str, threads: int, model: Path, device: str = "cpu"):
    torch.set_num_threads(threads)
    irodori_tts.checkpoint.TextToLatentRFDiT = FewStepModel
    irodori_tts.generation.sample_euler_rf_cfg = sample
    engine = InferenceRuntime.from_key(
        RuntimeKey(
            checkpoint=str(model / "model.safetensors"), model_device=device, codec_device=device
        )
    )

    def speak(text: str):
        said = engine.synthesize(SamplingRequest(text=text, voice_caption=voice, seed=SEED))
        return np.asarray(said.audio, np.float32).reshape(-1), said.sample_rate

    return speak
