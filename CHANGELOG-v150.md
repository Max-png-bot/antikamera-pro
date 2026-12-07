# v150 — Worker enrichment and tracker-input candidate gates

Deployed to `https://antikamera-pro.onrender.com/` on 2026-12-04 from commit `02692c4` for owner-authorized production testing. Deployment for testing does not mean the physical-device release gate has passed.

## Changes

- Keep the Worker’s base detector fixed at 192×144. When rolling Worker p95 exceeds 80 ms, reduce only subsequent enrichment: skip native-core scanning and ROI diagnostics, and limit high-resolution enrichment to four candidates. The legacy main-thread fallback inherits the reduced enrichment budget.
- Add default tracker-input gates: reject candidates whose maximum side exceeds 8 processing-grid pixels or whose center-to-ring contrast is below 3 robust noise sigmas. The raw detector list still reaches `scanStep()`.
- Keep dense texture-cluster suppression separately opt-in with `akpWorkerPilot=1&akpWorkerTextureGuard=1`; qualifying cluster members are all suppressed, with no representative retained. Overlapping qualifying neighborhoods are handled and covered by regression tests.
- Add compact Worker telemetry for base/enrichment stages, candidate filtering, dropped frames, ROI, and gyro. ROI and gyro remain diagnostic-only. Early ROI sampling remains separately opt-in.

## Validation and remaining release gate

- Local automated suite: passed (see `npm test`); JavaScript syntax, inline-script checks, and `git diff --check` passed.
- Synthetic Node stress timings are not mobile-device measurements.
- Physical Android/iPhone candidate-recall, false-positive, performance, and fallback checks remain outstanding. The default size/contrast gates affect all normal non-demo modes, including blink, continuous, and IR. Monitor for missed candidates and roll back to v149 if needed.
