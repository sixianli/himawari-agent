import { SPEECH_SAMPLE_RATE } from "./speech-features.ts";

export const HUMAN_VOICE_FILE = "silero-vad.int8.onnx";

const CHUNK = 512;
const CARRIED = 64;
const MEMORY = [2, 1, 128];
const LIKELY = 0.5;
const SHORTEST_VOICE_CHUNKS = 4;

export interface HumanVoice {
  heardIn(samples: Float32Array): Promise<boolean>;
}

export async function loadHumanVoice(file: string): Promise<HumanVoice> {
  const ort = await import("onnxruntime-node");
  const session = await ort.InferenceSession.create(file, {
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    executionMode: "sequential",
  });
  const rate = new ort.Tensor("int64", BigInt64Array.of(BigInt(SPEECH_SAMPLE_RATE)), []);
  return {
    async heardIn(samples) {
      const size = MEMORY.reduce((product, length) => product * length, 1);
      let memory = new ort.Tensor("float32", new Float32Array(size), MEMORY);
      let input = new Float32Array(CARRIED + CHUNK);
      let voiced = 0;
      for (let at = 0; at + CHUNK <= samples.length; at += CHUNK) {
        const next = new Float32Array(CARRIED + CHUNK);
        next.set(input.subarray(CHUNK));
        next.set(samples.subarray(at, at + CHUNK), CARRIED);
        input = next;
        const { output, stateN } = await session.run({
          input: new ort.Tensor("float32", input, [1, input.length]),
          state: memory,
          sr: rate,
        });
        if (!output || !stateN) throw new Error("SPEECH_MODEL_OUTPUT_INVALID");
        memory = stateN as typeof memory;
        if (Number(output.data[0]) >= LIKELY) voiced += 1;
        if (voiced >= SHORTEST_VOICE_CHUNKS) return true;
      }
      return false;
    },
  };
}
