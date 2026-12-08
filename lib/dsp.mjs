/**
 * Pure-JS DSP primitives for the NotchedNoise CLI.
 *
 * Math mirrors the browser engine in dspMath.ts: the same 20..18000 Hz clamp,
 * the same RBJ notch Q derived from octave bandwidth, and the same -12 dBFS
 * safety ceiling. No Web Audio, no native deps — just typed arrays and Math.
 */

export const HZ_MIN = 20;
export const HZ_MAX = 18000;

/** Preset notch centers used by the web app. */
export const PRESET_FREQUENCIES = [4000, 6000, 7000, 8000, 10000, 12000];

/** Hard output ceiling in dBFS. */
export const SAFETY_DBFS = -12;
/** Linear ceiling matching -12 dBFS (10 ** (-12 / 20) ~= 0.25119). */
export const SAFETY_LINEAR_GAIN = 10 ** (SAFETY_DBFS / 20);

/** Default symmetric fade window, in seconds. */
export const FADE_SECONDS = 1.5;

/** Default cascade depth for the dual-ear notch. */
export const DEFAULT_STAGES = 3;

const DEFAULT_SAMPLE_RATE = 48000;
const CALM_FALLBACK_HZ = 1000;

/**
 * Clamp a frequency into the playable 20..18000 Hz range.
 * Non-finite input falls back to 1000 Hz, then gets clamped.
 */
export function clampHz(hz, fallback = CALM_FALLBACK_HZ) {
  if (!Number.isFinite(hz)) {
    return Math.min(HZ_MAX, Math.max(HZ_MIN, fallback));
  }
  return Math.min(HZ_MAX, Math.max(HZ_MIN, hz));
}

/**
 * Notch Q from octave bandwidth.
 * Q = sqrt(2^bw) / (2^bw - 1), matching the web engine exactly.
 * Any bandwidth other than 0.5 is treated as 1 octave.
 */
export function notchQ(bandwidthOctaves) {
  const bw = bandwidthOctaves === 0.5 ? 0.5 : 1;
  const ratio = 2 ** bw;
  return Math.sqrt(ratio) / (ratio - 1);
}

/**
 * -3 dB-ish band edges around a center for an octave bandwidth.
 * low = center / 2^(bw/2), high = center * 2^(bw/2), all clamped.
 */
export function notchEdges(centerHz, bandwidthOctaves) {
  const center = clampHz(centerHz);
  const bw = bandwidthOctaves === 0.5 ? 0.5 : 1;
  const half = 2 ** (bw / 2);
  return {
    low: clampHz(center / half),
    high: clampHz(center * half),
    q: notchQ(bw),
  };
}

/** Octave verification around a target: half / center / double, each clamped. */
export function octaveVerify(hz) {
  return {
    center: clampHz(hz),
    half: clampHz(hz / 2),
    double: clampHz(hz * 2),
  };
}

/**
 * Standard RBJ Audio EQ Cookbook notch biquad.
 * Returns b0, b1, b2, a1, a2 already divided by a0.
 */
export function biquadNotchCoefficients(centerHz, q, sampleRate) {
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_SAMPLE_RATE;
  const f0 = clampHz(centerHz);
  const qq = Number.isFinite(q) && q > 0 ? q : notchQ(1);

  const w0 = (2 * Math.PI * f0) / rate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * qq);
  const a0 = 1 + alpha;

  return {
    b0: 1 / a0,
    b1: (-2 * cosW0) / a0,
    b2: 1 / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** Deterministic 32-bit PRNG (mulberry32) so renders are reproducible from a seed. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Scale a buffer so its absolute peak lands on `target`. */
function normalizePeak(samples, target) {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
  }
  if (peak > 0) {
    const gain = target / peak;
    for (let i = 0; i < samples.length; i += 1) samples[i] *= gain;
  }
  return samples;
}

/**
 * Deterministic noise buffer.
 * white: uniform [-1, 1]
 * pink:  Paul Kellet 7-pole approximation
 * brown: leaky integrator that stays centered (no DC drift)
 */
export function generateNoiseSamples(kind, length, seed = 1) {
  const n = Math.max(0, Math.floor(length));
  const out = new Float32Array(n);
  const rand = mulberry32(seed);

  if (kind === 'white') {
    for (let i = 0; i < n; i += 1) out[i] = rand() * 2 - 1;
    return out;
  }

  if (kind === 'pink') {
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < n; i += 1) {
      const w = rand() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    }
    return normalizePeak(out, 0.9);
  }

  if (kind === 'brown') {
    let last = 0;
    for (let i = 0; i < n; i += 1) {
      const w = rand() * 2 - 1;
      // Leaky integrator: grows like brown noise but decays back toward zero.
      last = (last + 0.02 * w) / 1.02;
      out[i] = last;
    }
    return normalizePeak(out, 0.9);
  }

  throw new Error(`Unknown noise kind: ${kind}`);
}

/**
 * Run `stages` identical notch biquads in series (direct form I).
 * Returns a fresh Float32Array; the input is not mutated.
 */
export function applyCascadedNotch(samples, centerHz, q, sampleRate, stages = DEFAULT_STAGES) {
  const { b0, b1, b2, a1, a2 } = biquadNotchCoefficients(centerHz, q, sampleRate);
  const depth = Number.isInteger(stages) && stages > 0 ? stages : DEFAULT_STAGES;

  let buf = Float64Array.from(samples);
  for (let stage = 0; stage < depth; stage += 1) {
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < buf.length; i += 1) {
      const x = buf[i];
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      buf[i] = y;
    }
  }
  return Float32Array.from(buf);
}

/**
 * Raised-cosine fade gain at position t in [0, 1].
 */
function raisedCosine(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

/**
 * Apply a symmetric raised-cosine fade in/out and scale the peak under a dBFS ceiling.
 *
 * The fade window is the smaller of `fadeSeconds` and a quarter of the buffer,
 * so short clips (e.g. duration < 3 s) keep a flat middle instead of collapsing.
 * A hair of headroom (0.999 of the ceiling) keeps quantized WAV peaks under -12 dBFS.
 */
export function applyEnvelopeAndCeiling(samples, sampleRate, ceilingDbfs = SAFETY_DBFS, fadeSeconds = FADE_SECONDS) {
  const out = Float32Array.from(samples);
  const n = out.length;
  if (n === 0) return out;

  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : DEFAULT_SAMPLE_RATE;
  const fade = Number.isFinite(fadeSeconds) && fadeSeconds > 0 ? fadeSeconds : FADE_SECONDS;
  const fadeSamples = Math.min(Math.round(fade * rate), Math.floor(n / 4));

  for (let i = 0; i < fadeSamples; i += 1) {
    const t = fadeSamples <= 1 ? 1 : i / (fadeSamples - 1);
    const gain = raisedCosine(t);
    out[i] *= gain;
    out[n - 1 - i] *= gain;
  }

  const ceiling = 10 ** (ceilingDbfs / 20);
  let peak = 0;
  for (let i = 0; i < n; i += 1) {
    const v = Math.abs(out[i]);
    if (v > peak) peak = v;
  }
  if (peak > 0) {
    const target = ceiling * 0.999;
    if (peak > target) {
      const gain = target / peak;
      for (let i = 0; i < n; i += 1) out[i] *= gain;
    }
  }
  return out;
}

/** Quantize a float sample to signed 16-bit PCM. */
function toPcm16(value) {
  const clamped = value < -1 ? -1 : value > 1 ? 1 : value;
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

/**
 * Encode interleaved stereo Float32 samples into a 44-byte-header PCM16 RIFF/WAVE Buffer.
 * Total length is exactly 44 + frames * 4 bytes.
 */
export function encodeStereoWav(leftSamples, rightSamples, sampleRate) {
  const frames = Math.min(leftSamples.length, rightSamples.length);
  const channels = 2;
  const bytesPerSample = 2;
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : DEFAULT_SAMPLE_RATE;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = frames * blockAlign;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * blockAlign, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    buffer.writeInt16LE(toPcm16(leftSamples[i]), offset);
    offset += 2;
    buffer.writeInt16LE(toPcm16(rightSamples[i]), offset);
    offset += 2;
  }

  return buffer;
}
