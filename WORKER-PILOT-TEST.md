# Worker pilot: manual device validation

## Current status

- Build: local, uncommitted **v148**. The Worker path has **not** been pushed or deployed; production remains on v147.
- The experiment is opt-in: append `?akpWorkerPilot=1`. Without it, v148 uses the existing main-thread path and is the paired baseline. Do not use production as the pilot URL.
- On eligible optical frames, the Worker performs the 192×144 detector pass using `ImageBitmap` + `OffscreenCanvas`; `BASE_RESULT` returns pixels to the existing main-thread consumers, then the Worker performs the existing high-resolution enrichment and diagnostic ROI pass. Only one frame is in flight; busy frames are counted and skipped to avoid out-of-order tracker updates. A Worker/API error or 4-second timeout disables the pilot and returns to the main-thread path.
- New 64×64 ROI features are measured for up to three already-tracked candidates; per-axis angular-velocity estimates come from DeviceOrientation. Both new diagnostic outputs are informational only and are not read by association, rating, or classification. The pre-existing v147 `S.gyroRate` motion gate is left unchanged in both variants so the paired comparison stays apples-to-apples. IR mode and USB thermal hardware are outside scope.
- Automated checks have not yet been run for physical hardware. No Android or iPhone has been tested in this workspace.

## Device run

Run both variants on the same physical device/browser, scene, lighting, route, camera, distance, and scan mode. Use at least three 30-second passes per variant, alternating baseline and pilot to reduce scene/order effects.

1. **Paired baseline:** open the same v148 local/staging build without `akpWorkerPilot=1`. Confirm the scanner works. In browser remote debugging, read `window.__akpOpticalDiag` once per second; record its rolling `fps` and total `frames`. No Worker should be constructed and no pilot panel should appear.
2. **Worker pilot:** open that same build with `?akpWorkerPilot=1` (use `&akpWorkerPilot=1` if another query already exists). Grant camera and, on iOS, orientation permission. Run the same route for the same duration.
3. Record `window.__akpOpticalDiag` (`fps`, `frames`, `pipeline`) and `window.__akpWorkerPilot` (`submitted`, `completed`, `droppedBusy`, `errors`, `opticalFps`, `completedFps`, `workerP95Ms`, `roundTripP95Ms`, `roiSamples`, `gyro`, `lastError`). The rolling optical FPS uses completed frames and is comparable in both variants. Note visible preview smoothness, stalls, heat, and battery impact.
4. Compare detection, not only throughput: for the same known reflective targets, record candidate tracks seen, misses, false candidates, and any change in the existing scanner’s behavior or classification. Use the existing “Почему?” panel and overlays. Do not treat ROI/gyro values as evidence or tune weights during this pilot.
5. **Fallback check:** separately use remote debugging to block `detector.worker.js` or simulate a Worker failure/timeout. Confirm the panel reports fallback and the main-thread scanner continues. Automated coverage also exercises missing Worker support, `createImageBitmap` rejection, cancellation, Worker errors, and the 4-second timeout.
6. Repeat on a physical Android device (Chrome) and a physical iPhone (Safari). Keep screenshots/notes local; camera frames remain on-device and are transferred only to the same-origin Worker.

## Record results

| Device / model | OS | Browser + version | Variant | Pass | Optical FPS | Submitted / completed / busy drops | Worker / RTT p95 | Targets found / misses / false candidates | Smoothness, heat, battery | Fallback OK |
|---|---|---|---|---:|---:|---|---|---|---|---|
|  |  |  | Baseline |  |  | — | — |  |  | — |
|  |  |  | Worker |  |  |  |  |  |  |  |
|  |  |  | Baseline |  |  | — | — |  |  | — |
|  |  |  | Worker |  |  |  |  |  |  |  |

## Release gate

The owner has explicitly requested a production opt-in pilot before the physical-device comparisons are complete. Treat deployment as an early, reversible pilot—not as evidence that this validation gate passed. Keep the Worker disabled by default; do not remove the `?akpWorkerPilot=1` opt-in or change production defaults until paired runs on physical Android and iPhone confirm no unacceptable FPS or detection regressions and the fallback check passes. Investigate any dropped-frame rate that coincides with missed candidates, Worker error/timeout, visible stall, or unacceptable heat/battery impact.
