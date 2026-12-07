# Worker pilot: manual device validation

## Current status

- Build: **v149 performance candidate**. v148 was deployed as an opt-in production pilot. The user-reported baseline tracked orange glint candidates on an iPhone body and an action-camera lens; the screenshots do not show a confirmed red `КАМЕРА?` result.
- In the v148 Worker run, the panel showed optical FPS 4.36–4.86, Worker p95 2416 ms, RTT p95 2429 ms, and 73–81 `droppedBusy`. The Worker path is being optimized without changing detector thresholds or output decisions. A synthetic parity suite passes 29/29; phone performance still needs measurement.
- The experiment is opt-in: append `?akpWorkerPilot=1`. Without it, v149 uses the unchanged main-thread path and is the paired baseline. Compare both URLs on the same production build and scene.
- On eligible optical frames, the Worker performs the 192×144 detector pass using `ImageBitmap` + `OffscreenCanvas`; `BASE_RESULT` returns pixels to the existing main-thread consumers, then the Worker performs the existing high-resolution enrichment and diagnostic ROI pass. `detectBlobs()` is run once; the main-thread consumer uses the returned base result. Only one frame is in flight; busy frames are skipped. A Worker/API error or 4-second timeout disables the pilot and returns to the main-thread path.
- New 64×64 ROI features are measured for up to three already-tracked candidates; per-axis angular-velocity estimates come from DeviceOrientation. Both new diagnostic outputs are informational only and are not read by association, rating, or classification. The pre-existing v147 `S.gyroRate` motion gate is unchanged. IR mode and USB thermal hardware are outside scope.
- A physical baseline/pilot run has been reported, but host model, OS, browser version, exact run duration, and fallback result are not recorded. A physical iPhone-host run remains open.

## Device run

Run both variants on the same physical device/browser, scene, lighting, route, camera, distance, and scan mode. Use at least three 30-second passes per variant, alternating baseline and pilot to reduce scene/order effects.

1. **Paired baseline:** open the production v149 URL without `akpWorkerPilot=1`. Confirm the scanner works. In browser remote debugging, read `window.__akpOpticalDiag` once per second; record its rolling `fps` and total `frames`. No Worker should be constructed and no pilot panel should appear.
2. **Worker pilot:** open the same production build with `?akpWorkerPilot=1` (use `&akpWorkerPilot=1` if another query already exists). Grant camera and, on iOS, orientation permission. Run the same route for the same duration.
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
