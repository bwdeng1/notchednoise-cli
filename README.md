# notchednoise-cli

Zero-dependency command-line tool to compute **dual-ear notched filter** parameters, verify octave relationships, and render local stereo WAV audio — powered by [NotchedNoise](https://notchednoise.com).

- **Offline-ready & fast**: No API keys, no login, no network required.
- **Zero npm dependencies**: Pure Node.js (`>= 18`) ESM.
- **RBJ-accurate biquads**: Standard Audio EQ Cookbook notch coefficients, with 0.5 or 1 octave bandwidth.
- **Preset frequencies**: 4, 6, 7, 8, 10, and 12 kHz.
- **Deterministic rendering**: White, pink, or brown noise through a 3-stage cascaded notch and a -12 dBFS safety ceiling.
- **Symmetric fades**: Raised-cosine fade in/out capped at 1.5 s per edge, so short clips keep a flat middle.
- **Scriptable**: Add `--json` to any command for shell pipelines and automation.

## Quick Start

```bash
git clone https://github.com/bwdeng1/notchednoise-cli.git
cd notchednoise-cli

# Notch parameters for both ears
node bin/notchednoise.mjs notch --left 8000 --right 6000

# Octave check around a frequency
node bin/notchednoise.mjs octave 8000

# List preset notch centers
node bin/notchednoise.mjs presets

# Render ten seconds of pink noise notched at 8 kHz (left) and 6 kHz (right)
node bin/notchednoise.mjs wav --left 8000 --right 6000 --noise pink --duration 10 --out notch.wav

# Machine-readable JSON
node bin/notchednoise.mjs notch --left 8000 --right 6000 --json
```

Or link globally from your local clone:

```bash
npm link
notchednoise notch --left 8000
```

## Example Output

### Dual-Ear Notch (`notchednoise notch --left 8000 --right 6000`)

```text
NotchedNoise — dual-ear notch parameters
  Left  ear: 8000 Hz | Q 1.4142 | band 5657-11314 Hz (1 octave)
  Right ear: 6000 Hz | Q 1.4142 | band 4243-8485 Hz (1 octave)
  Sample rate: 48000 Hz | cascade: 3 biquad stages
```

### Octave Check (`notchednoise octave 8000`)

```text
Octave check around 8000 Hz
  -1 octave (half):   4000 Hz
   center:            8000 Hz
  +1 octave (double): 16000 Hz
```

### WAV Render (`notchednoise wav --left 8000 --noise pink --duration 5 --out sample.wav`)

```text
Wrote sample.wav
  frames: 240000 | sample rate: 48000 Hz | duration: 5 s
  noise: pink | left notch: 8000 Hz | right notch: 8000 Hz | bandwidth: 1 oct
  peak: -12.0 dBFS | bytes: 960044
```

## Commands

| Command | Description |
| --- | --- |
| `notch --left <hz> [--right <hz>]` | Compute Q and band edges for one or both ears. |
| `octave <hz>` | Show the half / center / double octave around a frequency. |
| `presets` | List the built-in preset notch frequencies. |
| `wav --left <hz> [--right <hz>]` | Render a stereo WAV with a 3-stage cascaded notch per ear. |

Common flags: `--bandwidth 0.5|1`, `--sample-rate <hz>`, `--json`, `--help` / `-h`, `--version` / `-v`.

`wav` also accepts `--noise white|pink|brown`, `--duration <seconds>`, and `--out <file>`.

## Filter Math

- **Frequency clamp**: every center is clamped to `20 .. 18000 Hz`.
- **Notch Q** from octave bandwidth:
  `Q = sqrt(2^bw) / (2^bw - 1)`, so `bw = 1` gives `Q = sqrt(2)` and `bw = 0.5` gives about `2.871`.
- **Band edges**: `low = center / 2^(bw/2)`, `high = center * 2^(bw/2)`.
- **Biquad** (RBJ Audio EQ Cookbook notch, normalized by `a0`):
  with `w0 = 2*pi*f0/fs` and `alpha = sin(w0) / (2*Q)`,
  `b0 = 1/(1+alpha)`, `b1 = -2*cos(w0)/(1+alpha)`, `b2 = b0`,
  `a1 = -2*cos(w0)/(1+alpha)`, `a2 = (1-alpha)/(1+alpha)`.
- **Cascade**: three identical stages run in series per channel.
- **Envelope & ceiling**: a raised-cosine fade in/out of up to 1.5 s per edge (capped at a quarter of the clip), then the peak is scaled under `-12 dBFS`.
- **WAV**: 44-byte PCM16 stereo RIFF header, 48 kHz by default, length exactly `44 + frames * 4` bytes.

## Web App Companion

Prefer a visual, browser-based studio with live controls? Use the free tools on **NotchedNoise**:

- [NotchedNoise](https://notchednoise.com) — the main hub for notch-filtered listening and sound exploration
- [Notched ambient masker](https://notchednoise.com/tinnitus-masker) — shape a comfortable notched ambient soundscape
- [Browser tinnitus tone generator](https://notchednoise.com/tone-generator) — sweep and check tones directly in the browser
- [Browser masking sounds](https://notchednoise.com/masking-sounds) — pick from a library of background masking textures
- [Zero-upload local audio notch](https://notchednoise.com/studio) — process audio with the same RBJ notch math, entirely on your device

## Testing

```bash
npm test
```

## Non-medical notice

Personal acoustic utility for sound exploration and listening comfort only; it is not a medical device, hearing test, or clinical treatment.

## License

MIT — see [LICENSE](./LICENSE).
