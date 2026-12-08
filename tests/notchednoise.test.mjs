import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PRESET_FREQUENCIES,
  clampHz,
  notchQ,
  notchEdges,
  octaveVerify,
  applyCascadedNotch,
  applyEnvelopeAndCeiling,
  encodeStereoWav,
} from '../lib/dsp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'bin', 'notchednoise.mjs');
const CEILING = 10 ** (-12 / 20);

function sine(freq, sampleRate, seconds, amplitude = 0.5) {
  const n = Math.round(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

function rms(samples, start = 0) {
  let sum = 0;
  let count = 0;
  for (let i = start; i < samples.length; i += 1) {
    sum += samples[i] * samples[i];
    count += 1;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

function gainDb(before, after, start) {
  const a = rms(after, start);
  const b = rms(before, start);
  return 20 * Math.log10(a / b);
}

function runCli(args) {
  return execFileSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
}

test('clampHz keeps the 20..18000 range', () => {
  assert.equal(clampHz(5), 20);
  assert.equal(clampHz(30000), 18000);
  assert.equal(clampHz(8000), 8000);
  assert.equal(clampHz(Number.NaN), 1000);
});

test('notchQ matches the RBJ octave formula', () => {
  assert.ok(Math.abs(notchQ(1) - Math.SQRT2) < 1e-12);
  const expectedHalf = Math.sqrt(Math.SQRT2) / (Math.SQRT2 - 1);
  assert.ok(Math.abs(notchQ(0.5) - expectedHalf) < 1e-12);
  // Anything else collapses to a 1 octave Q.
  assert.ok(Math.abs(notchQ(2) - Math.SQRT2) < 1e-12);
});

test('notchEdges brackets the center by the octave half', () => {
  const edges = notchEdges(8000, 1);
  const half = 2 ** 0.5;
  assert.ok(Math.abs(edges.low - 8000 / half) < 1e-6);
  assert.ok(Math.abs(edges.high - 8000 * half) < 1e-6);
  assert.ok(Math.abs(edges.q - Math.SQRT2) < 1e-12);
  // A half-octave band is narrower.
  const narrow = notchEdges(8000, 0.5);
  assert.ok(narrow.low > edges.low);
  assert.ok(narrow.high < edges.high);
});

test('octaveVerify returns center, half, and double, all clamped', () => {
  assert.deepEqual(octaveVerify(8000), { center: 8000, half: 4000, double: 16000 });
  assert.deepEqual(octaveVerify(10), { center: 20, half: 20, double: 20 });
  assert.equal(octaveVerify(18000).double, 18000);
});

test('preset frequencies are the six documented centers', () => {
  assert.deepEqual(PRESET_FREQUENCIES, [4000, 6000, 7000, 8000, 10000, 12000]);
});

test('cascaded notch deeply attenuates the center and passes far frequencies', () => {
  const sampleRate = 48000;
  const seconds = 1;
  const skip = Math.round(sampleRate * 0.1);

  const centerBefore = sine(8000, sampleRate, seconds);
  const centerAfter = applyCascadedNotch(centerBefore, 8000, notchQ(1), sampleRate, 3);
  const centerGain = gainDb(centerBefore, centerAfter, skip);
  assert.ok(centerGain < -25, `expected < -25 dB attenuation at center, got ${centerGain.toFixed(2)} dB`);

  const passBefore = sine(1000, sampleRate, seconds);
  const passAfter = applyCascadedNotch(passBefore, 8000, notchQ(1), sampleRate, 3);
  const passGain = gainDb(passBefore, passAfter, skip);
  assert.ok(passGain > -1, `expected > -1 dB passband loss, got ${passGain.toFixed(2)} dB`);
});

test('encodeStereoWav writes a valid PCM16 stereo RIFF header with exact length', () => {
  const sampleRate = 48000;
  const frames = 1000;
  const left = new Float32Array(frames).fill(0.1);
  const right = new Float32Array(frames).fill(-0.1);
  const buf = encodeStereoWav(left, right, sampleRate);

  assert.equal(buf.length, 44 + frames * 4);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.readUInt32LE(4), 36 + frames * 4);
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  assert.equal(buf.toString('ascii', 12, 16), 'fmt ');
  assert.equal(buf.readUInt32LE(16), 16);
  assert.equal(buf.readUInt16LE(20), 1); // PCM
  assert.equal(buf.readUInt16LE(22), 2); // stereo
  assert.equal(buf.readUInt32LE(24), sampleRate);
  assert.equal(buf.readUInt32LE(28), sampleRate * 4);
  assert.equal(buf.readUInt16LE(32), 4);
  assert.equal(buf.readUInt16LE(34), 16);
  assert.equal(buf.toString('ascii', 36, 40), 'data');
  assert.equal(buf.readUInt32LE(40), frames * 4);
});

test('envelope keeps peak under -12 dBFS in both float and encoded PCM', () => {
  const sampleRate = 48000;
  const frames = Math.round(sampleRate * 5);
  const loud = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) loud[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.95;

  const shaped = applyEnvelopeAndCeiling(loud, sampleRate, -12, 1.5);
  let floatPeak = 0;
  for (const v of shaped) floatPeak = Math.max(floatPeak, Math.abs(v));
  assert.ok(floatPeak <= CEILING, `float peak ${floatPeak} exceeds ceiling ${CEILING}`);

  const wav = encodeStereoWav(shaped, shaped, sampleRate);
  let pcmPeak = 0;
  for (let i = 0; i < frames; i += 1) {
    const l = Math.abs(wav.readInt16LE(44 + i * 4)) / 32768;
    const r = Math.abs(wav.readInt16LE(46 + i * 4)) / 32768;
    pcmPeak = Math.max(pcmPeak, l, r);
  }
  assert.ok(pcmPeak <= CEILING, `encoded peak ${pcmPeak} exceeds ceiling ${CEILING}`);
});

test('short clips keep a flat middle instead of collapsing', () => {
  const sampleRate = 48000;
  const frames = Math.round(sampleRate * 1); // 1 second
  const samples = new Float32Array(frames).fill(0.5);
  const shaped = applyEnvelopeAndCeiling(samples, sampleRate, -12, 1.5);
  // Middle sample should be well above zero: fade window is capped at frames / 4.
  assert.ok(shaped[Math.floor(frames / 2)] > 0.1);
});

test('CLI notch --json runs and returns Q plus band edges', () => {
  const out = runCli(['notch', '--left', '8000', '--right', '6000', '--json']);
  const parsed = JSON.parse(out);
  assert.equal(parsed.left.centerHz, 8000);
  assert.equal(parsed.right.centerHz, 6000);
  assert.ok(Math.abs(parsed.left.q - Math.SQRT2) < 1e-9);
  assert.equal(parsed.bandwidthOctaves, 1);
  assert.equal(parsed.stages, 3);
});

test('CLI octave --json runs and returns a triple', () => {
  const parsed = JSON.parse(runCli(['octave', '8000', '--json']));
  assert.deepEqual(parsed, { center: 8000, half: 4000, double: 16000 });
});

test('CLI presets --json runs and lists every preset', () => {
  const parsed = JSON.parse(runCli(['presets', '--json']));
  assert.equal(parsed.count, PRESET_FREQUENCIES.length);
  assert.deepEqual(
    parsed.presets.map((p) => p.center),
    PRESET_FREQUENCIES,
  );
});

test('CLI wav --json writes a real WAV file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notchednoise-'));
  const outPath = join(dir, 'sample.wav');
  try {
    const parsed = JSON.parse(
      runCli([
        'wav',
        '--left', '8000',
        '--right', '6000',
        '--noise', 'pink',
        '--duration', '1',
        '--sample-rate', '48000',
        '--out', outPath,
        '--json',
      ]),
    );
    assert.equal(parsed.noise, 'pink');
    assert.equal(parsed.leftHz, 8000);
    assert.equal(parsed.rightHz, 6000);
    assert.equal(parsed.bytes, 44 + parsed.frames * 4);
    assert.ok(parsed.peakDbfs <= -12 + 0.01, `peak ${parsed.peakDbfs} dBFS exceeds ceiling`);

    const file = readFileSync(outPath);
    assert.equal(file.length, parsed.bytes);
    assert.equal(file.toString('ascii', 0, 4), 'RIFF');
    assert.equal(file.toString('ascii', 8, 12), 'WAVE');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI rejects bad input with a non-zero exit and clear stderr', () => {
  assert.throws(
    () => runCli(['notch', '--right', '6000', '--json']),
    (err) => err.status === 1 && /Missing required --left/.test(String(err.stderr)),
  );
  assert.throws(
    () => runCli(['wav', '--left', '8000', '--noise', 'green']),
    (err) => err.status === 1 && /Invalid --noise/.test(String(err.stderr)),
  );
  assert.throws(
    () => runCli(['octave', 'not-a-number']),
    (err) => err.status === 1 && /not a number/.test(String(err.stderr)),
  );
});
