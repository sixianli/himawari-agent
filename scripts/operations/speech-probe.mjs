import { setPriority } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [speechDirectory, stateRoot, recordingBase64, sourceJson] = process.argv.slice(2);
const SAMPLES = ["zh.wav", "ja.wav", "en.wav"];
const FETCH_MS = 60_000;
const say = (name, fields) => console.log(`OPS_SPEECH ${name} ${JSON.stringify(fields)}`);
const load = (file) => import(pathToFileURL(path.join(speechDirectory, file)).href);

async function timed(work) {
  const started = performance.now();
  const value = await work();
  return { value, ms: Math.round(performance.now() - started) };
}

function samplesOfWav(bytes) {
  const rate = bytes.readUInt32LE(24);
  let at = 12;
  while (bytes.toString("latin1", at, at + 4) !== "data") {
    at += 8 + bytes.readUInt32LE(at + 4);
    if (at + 8 > bytes.length) throw new Error("SAMPLE_UNREADABLE");
  }
  const size = Math.min(bytes.readUInt32LE(at + 4), bytes.length - at - 8);
  const samples = new Float32Array(size >> 1);
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = bytes.readInt16LE(at + 8 + 2 * index) / 32_768;
  return { samples, rate };
}

async function sample(baseUrl, name) {
  const response = await fetch(`${baseUrl}/test_wavs/${name}`, {
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!response.ok) throw new Error(`SAMPLE_REFUSED_${response.status}`);
  return samplesOfWav(Buffer.from(await response.arrayBuffer()));
}

function joined(recordings) {
  const samples = new Float32Array(recordings.reduce((sum, one) => sum + one.samples.length, 0));
  let at = 0;
  for (const one of recordings) {
    samples.set(one.samples, at);
    at += one.samples.length;
  }
  return { samples, rate: recordings[0].rate };
}

const { LocalSpeech, SENSE_VOICE_SOURCE, SPEECH_HOST_PRIORITY, SPEECH_THREADS } =
  await load("local-speech.js");
const { loadSenseVoiceModel } = await load("sense-voice-model.js");
const source = sourceJson ? JSON.parse(sourceJson) : SENSE_VOICE_SOURCE;
const speech = new LocalSpeech({ stateRoot, source });
const recording = Buffer.from(recordingBase64, "base64");
for (const name of ["first_message", "next_message"]) {
  const { ms } = await timed(() =>
    speech.transcribe({ bytes: recording, signal: new AbortController().signal }),
  );
  say(name, { ms });
}

setPriority(SPEECH_HOST_PRIORITY);
const { value: model, ms: loadMs } = await timed(() =>
  loadSenseVoiceModel(path.join(stateRoot, "models", source.name), SPEECH_THREADS),
);
say("model_load", { ms: loadMs });
const recordings = [];
for (const name of SAMPLES) recordings.push(await sample(source.baseUrl, name));
const clips = [
  ...recordings.map((one, index) => [SAMPLES[index], one]),
  ["all_joined", joined(recordings)],
];
for (const [name, { samples, rate }] of clips) {
  const { value: text, ms } = await timed(() => model.transcribe(samples, rate));
  say("clip", { name, seconds: Number((samples.length / rate).toFixed(1)), ms, text });
}
say("memory", { peak_mb: Math.round(process.resourceUsage().maxRSS / 1024) });
