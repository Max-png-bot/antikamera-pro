/* Production detector Worker. ImageBitmap is transferred to this thread and
   the fixed 192×144 frame is the only image buffer created; result pixels never
   travel back to the UI thread. */
importScripts('./detector-v2-core.js');

const FRAME_W = 192, FRAME_H = 144;
const detector = self.AKPDetectorV2Core.createDetector();
let frameCanvas = null, frameContext = null, activeEpoch = null;

function pixelsFromBitmap(bitmap, map) {
  if (typeof OffscreenCanvas !== 'function') throw new Error('OffscreenCanvas unavailable for ImageBitmap input');
  if (!frameCanvas) {
    frameCanvas = new OffscreenCanvas(FRAME_W, FRAME_H);
    frameContext = frameCanvas.getContext('2d', { willReadFrequently: true });
    if (!frameContext) throw new Error('OffscreenCanvas 2D context unavailable');
  }
  frameContext.clearRect(0, 0, FRAME_W, FRAME_H);
  frameContext.fillStyle = '#000';
  frameContext.fillRect(0, 0, FRAME_W, FRAME_H);
  if (map && map.dw && map.dh) {
    frameContext.drawImage(bitmap, map.sx, map.sy, map.sw, map.sh, map.dx, map.dy, map.dw, map.dh);
  } else {
    frameContext.drawImage(bitmap, 0, 0, FRAME_W, FRAME_H);
  }
  return frameContext.getImageData(0, 0, FRAME_W, FRAME_H).data;
}

function closeBitmap(bitmap) {
  try { if (bitmap && typeof bitmap.close === 'function') bitmap.close(); } catch (_) {}
}

function processMessage(message) {
  const started = performance.now();
  const settings = message.settings || {};
  if (activeEpoch !== message.epoch) {
    detector.reset();
    activeEpoch = message.epoch;
  }
  let pixels = null;
  try {
    pixels = message.bitmap
      ? pixelsFromBitmap(message.bitmap, message.map)
      : message.pixels;
    if (!pixels) throw new Error('frame pixels or transferable ImageBitmap required');
    const result = detector.processFrame({
      pixels,
      mode: settings.mode,
      threshold: settings.threshold,
      phaseOn: !!message.phaseOn,
      flashAvailable: !!settings.flashAvailable,
      cycleId: settings.cycleId,
      cameraShiftX: settings.cameraShiftX,
      cameraShiftY: settings.cameraShiftY,
      gyroMagnitude: settings.gyroMagnitude,
      roiEnabled: settings.roiEnabled !== false
    });
    const workerMs = performance.now() - started;
    self.postMessage({ type: 'RESULT', id: message.id, epoch: message.epoch, result, workerMs });
  } finally {
    closeBitmap(message.bitmap);
  }
}

self.onmessage = function (event) {
  const message = event.data || {};
  if (message.type === 'RESET') {
    detector.reset(); activeEpoch = null;
    return;
  }
  if (message.type !== 'PROCESS_FRAME') return;
  try {
    processMessage(message);
  } catch (error) {
    closeBitmap(message.bitmap);
    self.postMessage({ type: 'ERROR', id: message.id,
      error: String(error && error.message || error || 'worker processing error') });
  }
};
