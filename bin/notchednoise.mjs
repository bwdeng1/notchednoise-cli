#!/usr/bin/env node
/**
 * notchednoise — zero-dependency CLI for dual-ear notched filter parameters,
 * octave checks, and local stereo WAV rendering.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HZ_MIN,
  HZ_MAX,
  PRESET_FREQUENCIES,
  SAFETY_DBFS,
  clampHz,
  notchQ,
  notchEdges,
  octaveVerify,
  generateNoiseSamples,
  applyCascadedNotch,
  applyEnvelopeAndCeiling,
  encodeStereoWav,
} from '../lib/dsp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'));

class UsageError extends Error {}

const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_DURATION = 5;
const DEFAULT_BANDWIDTH = 1;
const DEFAULT_NOISE = 'pink';
const NOISE_KINDS = ['white', 'pink', 'brown'];

function parseFlags(argv) {
  const opts = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--version' || arg === '-v') {
      opts.version = true;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`Option --${key} requires a value`);
      }
      opts[key] = value;
      i += 1;
    } else {
      positionals.push(arg);
    }
  }
  return { opts, positionals };
}

function parseHz(value, flag) {
  if (value === undefined) {
    throw new UsageError(`Missing required --${flag} (Hz)`);
  }
  const text = String(value).trim();
  const n = Number(text);
  if (text === '' || !Number.isFinite(n)) {
    throw new UsageError(`Invalid --${flag}: "${value}" is not a number`);
  }
  if (n < HZ_MIN || n > HZ_MAX) {
    throw new UsageError(`--${flag} must be between ${HZ_MIN} and ${HZ_MAX} Hz (got ${n})`);
  }
  return clampHz(n);
}

function parsePositionalHz(value, label) {
  if (value === undefined) {
    throw new UsageError(`Missing required <hz> argument for ${label}`);
  }
  const text = String(value).trim();
  const n = Number(text);
  if (text === '' || !Number.isFinite(n)) {
    throw new UsageError(`Invalid <hz>: "${value}" is not a number`);
  }
  if (n < HZ_MIN || n > HZ_MAX) {
    throw new UsageError(`<hz> must be between ${HZ_MIN} and ${HZ_MAX} (got ${n})`);
  }
  return clampHz(n);
}

function parseBandwidth(value) {
  if (value === undefined) return DEFAULT_BANDWIDTH;
  if (value === '0.5') return 0.5;
  if (value === '1') return 1;
  throw new UsageError(`Invalid --bandwidth: "${value}" (use 0.5 or 1)`);
}

function parseSampleRate(value) {
  if (value === undefined) return DEFAULT_SAMPLE_RATE;
  const text = String(value).trim();
  const n = Number(text);
  if (!Number.isInteger(n) || n < 8000 || n > 192000) {
    throw new UsageError(`Invalid --sample-rate: "${value}" (integer 8000..192000)`);
  }
  return n;
}

function parseDuration(value) {
  if (value === undefined) return DEFAULT_DURATION;
  const text = String(value).trim();
  const n = Number(text);
  if (text === '' || !Number.isFinite(n) || n <= 0 || n > 600) {
    throw new UsageError(`Invalid --duration: "${value}" (seconds > 0 and <= 600)`);
  }
  return n;
}

function parseNoise(value) {
  if (value === undefined) return DEFAULT_NOISE;
  if (!NOISE_KINDS.includes(value)) {
    throw new UsageError(`Invalid --noise: "${value}" (use ${NOISE_KINDS.join(', ')})`);
  }
  return value;
}

function fmt(n, digits = 0) {
  return Number(n).toFixed(digits);
}

function printHelp() {
  const lines = [
    'notchednoise — dual-ear notched filter CLI',
    '',
    'Usage:',
    '  notchednoise notch --left <hz> [--right <hz>] [--bandwidth 0.5|1] [--sample-rate 48000] [--json]',
    '  notchednoise octave <hz> [--json]',
    '  notchednoise presets [--json]',
    '  notchednoise wav --left <hz> [--right <hz>] [--noise white|pink|brown] [--duration 5] \\',
    '                 [--bandwidth 0.5|1] [--sample-rate 48000] [--out sample.wav] [--json]',
    '  notchednoise --help | -h',
    '  notchednoise --version | -v',
    '',
    'Commands:',
    '  notch    Compute Q and band edges for one or both ears.',
    '  octave   Show the half / center / double octave around a frequency.',
    '  presets  List the built-in preset notch frequencies.',
    '  wav      Render a stereo WAV with a 3-stage cascaded notch per ear.',
    '',
    `Frequency range: ${HZ_MIN}..${HZ_MAX} Hz. Output ceiling: ${SAFETY_DBFS} dBFS.`,
    '',
    'Examples:',
    '  notchednoise notch --left 8000 --right 6000 --json',
    '  notchednoise octave 8000',
    '  notchednoise wav --left 8000 --right 6000 --noise pink --duration 10 --out notch.wav',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function commandNotch(opts) {
  const leftHz = parseHz(opts.left, 'left');
  const rightHz = opts.right === undefined ? leftHz : parseHz(opts.right, 'right');
  const bandwidth = parseBandwidth(opts.bandwidth);
  const sampleRate = parseSampleRate(opts['sample-rate']);

  const left = { centerHz: leftHz, ...notchEdges(leftHz, bandwidth), bandwidthOctaves: bandwidth };
  const right = { centerHz: rightHz, ...notchEdges(rightHz, bandwidth), bandwidthOctaves: bandwidth };

  if (opts.json) {
    const payload = {
      left: { centerHz: left.centerHz, q: left.q, lowHz: left.low, highHz: left.high },
      right: { centerHz: right.centerHz, q: right.q, lowHz: right.low, highHz: right.high },
      bandwidthOctaves: bandwidth,
      sampleRate,
      stages: 3,
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  const leftEdge = `${fmt(left.low)}-${fmt(left.high)} Hz`;
  const rightEdge = `${fmt(right.low)}-${fmt(right.high)} Hz`;
  const lines = [
    'NotchedNoise — dual-ear notch parameters',
    `  Left  ear: ${fmt(left.centerHz)} Hz | Q ${fmt(left.q, 4)} | band ${leftEdge} (${bandwidth} octave)`,
    `  Right ear: ${fmt(right.centerHz)} Hz | Q ${fmt(right.q, 4)} | band ${rightEdge} (${bandwidth} octave)`,
    `  Sample rate: ${sampleRate} Hz | cascade: 3 biquad stages`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function commandOctave(opts, positionals) {
  const hz = parsePositionalHz(positionals[0], 'octave');
  const check = octaveVerify(hz);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(check, null, 2)}\n`);
    return;
  }
  const lines = [
    `Octave check around ${fmt(check.center)} Hz`,
    `  -1 octave (half):   ${fmt(check.half)} Hz`,
    `   center:             ${fmt(check.center)} Hz`,
    `  +1 octave (double): ${fmt(check.double)} Hz`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function commandPresets(opts) {
  if (opts.json) {
    const payload = {
      count: PRESET_FREQUENCIES.length,
      presets: PRESET_FREQUENCIES.map((hz) => octaveVerify(hz)),
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  const lines = [`NotchedNoise preset frequencies (${PRESET_FREQUENCIES.length})`];
  for (const hz of PRESET_FREQUENCIES) {
    const v = octaveVerify(hz);
    lines.push(`  ${fmt(hz)} Hz  (half ${fmt(v.half)} Hz, double ${fmt(v.double)} Hz)`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

function commandWav(opts) {
  const leftHz = parseHz(opts.left, 'left');
  const rightHz = opts.right === undefined ? leftHz : parseHz(opts.right, 'right');
  const noise = parseNoise(opts.noise);
  const duration = parseDuration(opts.duration);
  const bandwidth = parseBandwidth(opts.bandwidth);
  const sampleRate = parseSampleRate(opts['sample-rate']);
  const out = opts.out === undefined ? 'sample.wav' : opts.out;
  if (typeof out !== 'string' || out.trim() === '') {
    throw new UsageError('Invalid --out: expected a file path');
  }

  const q = notchQ(bandwidth);
  const frames = Math.max(1, Math.round(duration * sampleRate));

  let left = generateNoiseSamples(noise, frames, 0x1a2b3c4d);
  let right = generateNoiseSamples(noise, frames, 0x5e6f7a8b);
  left = applyCascadedNotch(left, leftHz, q, sampleRate, 3);
  right = applyCascadedNotch(right, rightHz, q, sampleRate, 3);
  left = applyEnvelopeAndCeiling(left, sampleRate, SAFETY_DBFS);
  right = applyEnvelopeAndCeiling(right, sampleRate, SAFETY_DBFS);

  let peak = 0;
  for (let i = 0; i < frames; i += 1) {
    const l = Math.abs(left[i]);
    const r = Math.abs(right[i]);
    if (l > peak) peak = l;
    if (r > peak) peak = r;
  }
  const peakDbfs = peak > 0 ? 20 * Math.log10(peak) : -Infinity;

  const buffer = encodeStereoWav(left, right, sampleRate);
  writeFileSync(out, buffer);

  if (opts.json) {
    const payload = {
      out,
      bytes: buffer.length,
      frames,
      sampleRate,
      duration,
      noise,
      leftHz,
      rightHz,
      bandwidthOctaves: bandwidth,
      stages: 3,
      peakDbfs: Number.isFinite(peakDbfs) ? Math.round(peakDbfs * 100) / 100 : null,
      ceilingDbfs: SAFETY_DBFS,
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  const lines = [
    `Wrote ${out}`,
    `  frames: ${frames} | sample rate: ${sampleRate} Hz | duration: ${duration} s`,
    `  noise: ${noise} | left notch: ${fmt(leftHz)} Hz | right notch: ${fmt(rightHz)} Hz | bandwidth: ${bandwidth} oct`,
    `  peak: ${fmt(peakDbfs, 1)} dBFS | bytes: ${buffer.length}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function main(argv) {
  const { opts, positionals } = parseFlags(argv);

  if (opts.version) {
    process.stdout.write(`${PKG.version}\n`);
    return;
  }

  const command = positionals[0];
  if (opts.help || command === undefined) {
    printHelp();
    return;
  }

  switch (command) {
    case 'notch':
      commandNotch(opts);
      break;
    case 'octave':
      commandOctave(opts, positionals.slice(1));
      break;
    case 'presets':
      commandPresets(opts);
      break;
    case 'wav':
      commandWav(opts);
      break;
    default:
      throw new UsageError(`Unknown command: "${command}" (try --help)`);
  }
}

try {
  main(process.argv.slice(2));
} catch (err) {
  if (err instanceof UsageError) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
