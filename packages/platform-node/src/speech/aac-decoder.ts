import LibAV from "@moq/libav";
import { type AacTrack, aacTrack } from "./mp4-aac.ts";

export interface Recording {
  readonly samples: Float32Array;
  readonly rate: number;
}

const AAC_FRAME_SAMPLES = 1024;
const AUDIO_STREAM = 1;
const AAC_CODEC = 86_018;
const PLANAR_FLOAT = 8;

export async function decodedRecording(file: Uint8Array): Promise<Recording | null> {
  const track = aacTrack(file);
  return track ? decodedTrack(track) : null;
}

async function decodedTrack(track: AacTrack): Promise<Recording | null> {
  const libav = await LibAV.LibAV({ noworker: true, nothreads: true });
  const [, context, packet, frame] = await libav.ff_init_decoder("aac", {
    codecpar: {
      codec_type: AUDIO_STREAM,
      codec_id: AAC_CODEC,
      format: PLANAR_FLOAT,
      extradata: track.configuration,
    },
  });
  const decoded = await libav.ff_decode_multi(
    context,
    packet,
    frame,
    track.frames.map((data, index) => ({
      data,
      pts: index * AAC_FRAME_SAMPLES,
      dts: index * AAC_FRAME_SAMPLES,
    })),
    true,
  );
  await libav.ff_free_decoder(context, packet, frame);
  const rate = decoded[0]?.sample_rate;
  if (!rate) return null;
  const channels = decoded.map(({ data, format, sample_rate: sampleRate }) => {
    const first: unknown = Array.isArray(data) ? data[0] : data;
    if (format !== PLANAR_FLOAT || sampleRate !== rate || !(first instanceof Float32Array))
      throw new Error("SPEECH_AUDIO_FORMAT_UNSUPPORTED");
    return first;
  });
  const samples = new Float32Array(channels.reduce((total, { length }) => total + length, 0));
  let at = 0;
  for (const channel of channels) {
    samples.set(channel, at);
    at += channel.length;
  }
  return { samples, rate };
}
