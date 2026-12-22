export const SPEECH_SAMPLE_RATE = 16_000;
export const FEATURE_BINS = 80;

const FRAME_SAMPLES = 400;
const FRAME_STEP = 160;
const FFT_SIZE = 512;
const LOWEST_HERTZ = 20;
const PREEMPHASIS = 0.97;
const SMALLEST_ENERGY = 1.1920929e-7;
const FULL_SCALE = 32_768;
const FILTER_ZEROS = 24;
const FILTER_ROLLOFF = 0.95;

export function resampled(samples: Float32Array, rate: number): Float32Array {
  if (rate === SPEECH_SAMPLE_RATE) return samples;
  const step = rate / SPEECH_SAMPLE_RATE;
  const cutoff = Math.min(1, 1 / step) * FILTER_ROLLOFF;
  const reach = Math.ceil(FILTER_ZEROS * Math.max(1, step));
  const output = new Float32Array(Math.floor(samples.length / step));
  for (let index = 0; index < output.length; index += 1) {
    const center = index * step;
    const last = Math.min(samples.length - 1, Math.floor(center + reach));
    let sum = 0;
    let weights = 0;
    for (let at = Math.max(0, Math.ceil(center - reach)); at <= last; at += 1) {
      const distance = center - at;
      const angle = Math.PI * cutoff * distance;
      const weight =
        (angle === 0 ? 1 : Math.sin(angle) / angle) *
        (0.5 + 0.5 * Math.cos((Math.PI * distance) / reach));
      sum += (samples[at] ?? 0) * weight;
      weights += weight;
    }
    output[index] = sum / weights;
  }
  return output;
}

const mel = (hertz: number) => 1127 * Math.log(1 + hertz / 700);

const MEL_FILTERS: readonly (readonly (readonly [bin: number, weight: number])[])[] = (() => {
  const lowest = mel(LOWEST_HERTZ);
  const width = (mel(SPEECH_SAMPLE_RATE / 2) - lowest) / (FEATURE_BINS + 1);
  return Array.from({ length: FEATURE_BINS }, (_, index) => {
    const left = lowest + index * width;
    const center = left + width;
    const right = center + width;
    const filter: [number, number][] = [];
    for (let bin = 0; bin < FFT_SIZE / 2; bin += 1) {
      const at = mel((bin * SPEECH_SAMPLE_RATE) / FFT_SIZE);
      if (at > left && at < right)
        filter.push([bin, at <= center ? (at - left) / width : (right - at) / width]);
    }
    return filter;
  });
})();

const WINDOW = Float64Array.from(
  { length: FRAME_SAMPLES },
  (_, index) => 0.54 - 0.46 * Math.cos((2 * Math.PI * index) / (FRAME_SAMPLES - 1)),
);
const TURN = Float64Array.from({ length: FFT_SIZE / 2 }, (_, index) =>
  Math.cos((2 * Math.PI * index) / FFT_SIZE),
);
const TURN_DOWN = Float64Array.from(
  { length: FFT_SIZE / 2 },
  (_, index) => -Math.sin((2 * Math.PI * index) / FFT_SIZE),
);

function transform(real: Float64Array, imaginary: Float64Array): void {
  for (let index = 1, other = 0; index < FFT_SIZE; index += 1) {
    let bit = FFT_SIZE >> 1;
    for (; other & bit; bit >>= 1) other ^= bit;
    other ^= bit;
    if (index < other) {
      const moved = real[index] ?? 0;
      real[index] = real[other] ?? 0;
      real[other] = moved;
    }
  }
  for (let size = 2; size <= FFT_SIZE; size *= 2) {
    const half = size / 2;
    const stride = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size)
      for (let step = 0; step < half; step += 1) {
        const cosine = TURN[step * stride] ?? 0;
        const sine = TURN_DOWN[step * stride] ?? 0;
        const high = start + step;
        const low = high + half;
        const lowReal = real[low] ?? 0;
        const lowImaginary = imaginary[low] ?? 0;
        const turnedReal = lowReal * cosine - lowImaginary * sine;
        const turnedImaginary = lowReal * sine + lowImaginary * cosine;
        real[low] = (real[high] ?? 0) - turnedReal;
        imaginary[low] = (imaginary[high] ?? 0) - turnedImaginary;
        real[high] = (real[high] ?? 0) + turnedReal;
        imaginary[high] = (imaginary[high] ?? 0) + turnedImaginary;
      }
  }
}

function frameEnergies(samples: Float32Array, start: number): Float32Array {
  const real = new Float64Array(FFT_SIZE);
  const imaginary = new Float64Array(FFT_SIZE);
  let mean = 0;
  for (let index = 0; index < FRAME_SAMPLES; index += 1) {
    const value = (samples[start + index] ?? 0) * FULL_SCALE;
    real[index] = value;
    mean += value / FRAME_SAMPLES;
  }
  let previous = (real[0] ?? 0) - mean;
  for (let index = 0; index < FRAME_SAMPLES; index += 1) {
    const value = (real[index] ?? 0) - mean;
    real[index] = (value - PREEMPHASIS * previous) * (WINDOW[index] ?? 0);
    previous = value;
  }
  transform(real, imaginary);
  return Float32Array.from(MEL_FILTERS, (filter) => {
    let energy = 0;
    for (const [bin, weight] of filter)
      energy += weight * ((real[bin] ?? 0) ** 2 + (imaginary[bin] ?? 0) ** 2);
    return Math.log(Math.max(energy, SMALLEST_ENERGY));
  });
}

export interface StackedFeatures {
  readonly values: Float32Array;
  readonly rows: number;
  readonly width: number;
}

export function stackedFeatures(
  samples: Float32Array,
  model: {
    readonly stack: number;
    readonly shift: number;
    readonly shiftBy: Float32Array;
    readonly scaleBy: Float32Array;
  },
): StackedFeatures {
  const frames = Array.from(
    { length: Math.max(0, Math.floor((samples.length - FRAME_SAMPLES) / FRAME_STEP) + 1) },
    (_, index) => frameEnergies(samples, index * FRAME_STEP),
  );
  const rows = Math.max(0, Math.floor((frames.length - model.stack) / model.shift) + 1);
  const width = model.stack * FEATURE_BINS;
  const values = new Float32Array(rows * width);
  for (let row = 0; row < rows; row += 1)
    for (let column = 0; column < width; column += 1) {
      const energy =
        frames[row * model.shift + Math.floor(column / FEATURE_BINS)]?.[column % FEATURE_BINS] ?? 0;
      values[row * width + column] =
        (energy + (model.shiftBy[column] ?? 0)) * (model.scaleBy[column] ?? 0);
    }
  return { values, rows, width };
}

export function speechStretches(
  samples: Float32Array,
  shortestSeconds: number,
  longestSeconds: number,
): readonly Float32Array[] {
  const shortest = shortestSeconds * SPEECH_SAMPLE_RATE;
  const longest = longestSeconds * SPEECH_SAMPLE_RATE;
  const quietSpan = SPEECH_SAMPLE_RATE / 5;
  const stretches: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > longest) {
    let cut = start + longest;
    let quietest = Number.POSITIVE_INFINITY;
    for (let at = start + shortest; at + quietSpan <= start + longest; at += quietSpan / 2) {
      let energy = 0;
      for (let index = at; index < at + quietSpan; index += 1) energy += (samples[index] ?? 0) ** 2;
      if (energy < quietest) {
        quietest = energy;
        cut = at + quietSpan / 2;
      }
    }
    stretches.push(samples.subarray(start, cut));
    start = cut;
  }
  stretches.push(samples.subarray(start));
  return stretches;
}
