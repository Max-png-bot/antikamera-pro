<div align="center">

# AntiCamera PRO

**Find a hidden camera in 2 minutes with the phone you already have.**

[![Try it now](https://img.shields.io/badge/▶_Open_the_app-antikamera--pro.onrender.com-2ea043?style=for-the-badge)](https://antikamera-pro.onrender.com/)
[![Languages](https://img.shields.io/badge/languages-16-blue?style=for-the-badge)](#languages)
[![Free core](https://img.shields.io/badge/core-free_forever-brightgreen?style=for-the-badge)](#what-is-free)

</div>

---

## The problem

You check into a hotel, an Airbnb, a fitting room, an office. Is there a camera?
Police find hidden cameras in short-term rentals **every week**. Commercial "bug sweepers"
cost $50–300, false-alarm constantly, and you don't own one when you need it.

Your phone already has everything required: a flash, a sensor, and a browser.

## How it works — two physical methods, not "noise detection"

### 1. Lens glint (retro-reflection)

Every camera lens is built from curved glass with an anti-reflective coating, precisely so that
light goes *in*. Shine a light at it and a small fraction comes back **straight at the source** —
that is retro-reflection. It is the same physics that makes cat eyes glow and animal eyeshine
in flash photography, and the same reason red-eye exists.

The trick is timing. A glossy surface reflects light instantly and diffusely. A lens returns a
bright, *coherent* spot **in phase with the flash**. AntiCamera fires the flash in a timed burst
and correlates the returned brightness with the flash envelope. Surfaces that merely look
shiny drop out; lenses and CCD sensors stand out.

Algorithm: per-frame luminance sampling inside the target region → normalised correlation against
the flash envelope → peak/width/shape gating → confidence score. Hand-shake is compensated with
the device gyroscope.

### 2. Thermal

Running electronics warm up. A camera, an SDI transmitter or a Raspberry Pi behind a wall or a
vent grille forms a small, *persistent* warm spot — stable across frames, unlike a person walking
past or sunlight on a windowsill.

Attach a USB-C thermal camera (or load a recorded clip) and the app computes per-pixel temporal
variance and looks for small, stable, hot outliers. Threshold, confirmation time and target size
are tunable in PRO.

## Try it

**→ https://antikamera-pro.onrender.com/**

No install. No account. Works offline after the first load (PWA). Runs entirely in the browser —
**no video or image ever leaves your device**. There is no upload endpoint, because there is no upload.

### Languages

`ru` `en` `de` `es` `fr` `it` `pt` `tr` `ar` `hi` `id` `th` `vi` `zh` `ja` `ko`

Each locale has its own landing page, e.g. `/de/`, `/ja/`, `/ar/`.

### What is free

The two detectors, the gyro compensation, the glossy-surface rejection, the hotel-room checklist
and the PDF scan report are **free forever**. PRO (one-time, no subscription) adds finer tuning,
a 80-entry detection log, and report export with findings for confronting a host.

## Honest limits

This is a physical detector, not magic:

- A camera that is **powered off** does not glint and does not warm up. Nothing detects a dead camera.
- A **matte, deeply recessed or heavily hooded** lens may not return enough light. Cheap pinhole
  cameras behind a 0.5 mm hole are the hard case.
- **IR illumination** is easy to spot with a phone sensor, but only if the camera uses it in the dark.
- No phone app is a 100% guarantee. This makes two physically sound methods *practical*, quickly,
  with hardware you already carry.

## Privacy

There is no analytics SDK, no ad network, no account, no upload. Video frames are processed in a
Web Worker and discarded. The only network call is an optional licence check when you redeem a
PRO code.

## Tech

Vanilla JS single page · Web Worker processing pipeline · PWA with offline cache · Cloudflare-less
static hosting · separate payment API. No framework, no build step, ~200 KB.

## Running it yourself

```bash
git clone https://github.com/Max-png-bot/antikamera-pro
cd antikamera-pro
python3 -m http.server 8080 --directory site
# open http://localhost:8080
```

The detectors work offline. The PRO licence check is the only part that needs the API.

---

<div align="center">
<sub>Built because "just check the smoke detector" is not a security plan.</sub>
</div>
