<div align="center">

# AntiCamera PRO

**A privacy-first web app for checking a room for possible hidden-camera clues.**

[![Open the app](https://img.shields.io/badge/Open_the_app-antikamera--pro.onrender.com-2ea043?style=for-the-badge)](https://antikamera-pro.onrender.com/)
[![Room-check guides](https://img.shields.io/badge/Read_room--check_guides-blue?style=for-the-badge)](https://antikamera-pro.onrender.com/blog/)
[![Languages](https://img.shields.io/badge/languages-16-blue?style=for-the-badge)](https://antikamera-pro.onrender.com/en/)

</div>

---

## What it does

AntiCamera PRO is a browser-based screening aid for a room inspection. It can help you decide which objects to examine directly by showing possible optical reflections and, with a compatible thermal source, persistent warm areas.

- **Optical mode:** evaluates visible reflections and, on supported devices/modes, repeated responses to flash pulses.
- **Thermal mode:** analyzes compatible thermal-camera video; an ordinary phone camera is not a thermal camera.
- **Room-check guides:** explain non-invasive inspection steps, device limits and safe next actions.
- **Privacy-first processing:** video frames are analyzed on the device and are not uploaded to the app server.

## Important limits

An orange glint or a strong candidate label is **not proof of a camera**. Glass, polished metal, LEDs and screens can reflect light. A camera may be missed because of its angle, lens covering, lighting, device or browser limitations, or because it is powered off. No alert does not prove that a room is camera-free.

The app does not identify a device model, detect radio signals, scan Wi-Fi from the browser, or certify a room as safe. Treat its output as a prompt to inspect an object directly, not as a security guarantee.

## Try it

- **Open the web app:** <https://antikamera-pro.onrender.com/>
- **Russian product and plans page:** <https://antikamera-pro.onrender.com/landing/>
- **English guides:** <https://antikamera-pro.onrender.com/blog/>
- **Russian guides:** <https://antikamera-pro.onrender.com/blog/ru/>

The PWA can be installed from a supported mobile browser. Core inspection tools are available without installing a native app; some features depend on the phone, browser and compatible thermal hardware.

## Languages

The interface has 16 localized entry pages: `ru`, `en`, `de`, `es`, `fr`, `it`, `pt`, `tr`, `ar`, `hi`, `id`, `th`, `vi`, `zh`, `ja` and `ko`.

## Run locally

Requires Node.js 18 or newer for tests. To serve the static app without a build step:

```bash
git clone https://github.com/Max-png-bot/antikamera-pro.git
cd antikamera-pro
python3 -m http.server 8080 --directory site
```

Open <http://localhost:8080>. Run the automated checks with:

```bash
npm test
```

Use the app only for lawful, non-invasive checks of spaces you are entitled to inspect. It is not a certified security instrument.
