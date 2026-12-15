/* Production detector Worker. Keep the established 192×144 tracked pass,
   add a 256×192 continuous-torch DoG radar, and retain the native 240×240
   enrichment crop. Only compact response metadata returns to the UI thread. */
importScripts('./optical-temporal-filter.js', './detector-v2-core.js');

const FRAME_W = 192, FRAME_H = 144;
const RADAR_W = 256, RADAR_H = 192;
const DETAIL_W = 240, DETAIL_H = 240;
const detector = self.AKPDetectorV2Core.createDetector();
let frameCanvas = null, frameContext = null, radarCanvas = null, radarContext = null,
  detailCanvas = null, detailContext = null, activeEpoch = null;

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

/* Draw the middle 240×240 source pixels 1:1: no intermediate resize or use of
   the overview's 192×144 map. Cameras below this native resolution skip detail. */
function radarPixelsFromBitmap(bitmap, map) {
  if (typeof OffscreenCanvas !== 'function') throw new Error('OffscreenCanvas unavailable for radar input');
  if (!bitmap) return null;
  if (!radarCanvas) {
    radarCanvas = new OffscreenCanvas(RADAR_W, RADAR_H);
    radarContext = radarCanvas.getContext('2d', { willReadFrequently: true });
    if (!radarContext) throw new Error('OffscreenCanvas radar context unavailable');
  }
  radarContext.clearRect(0, 0, RADAR_W, RADAR_H);
  if (map && map.sw > 0 && map.sh > 0)
    radarContext.drawImage(bitmap, map.sx, map.sy, map.sw, map.sh, 0, 0, RADAR_W, RADAR_H);
  else radarContext.drawImage(bitmap, 0, 0, RADAR_W, RADAR_H);
  return radarContext.getImageData(0, 0, RADAR_W, RADAR_H).data;
}

function detailPixelsFromBitmap(bitmap, cropPlan) {
  if (typeof OffscreenCanvas !== 'function') throw new Error('OffscreenCanvas unavailable for native detail input');
  if (!bitmap || bitmap.width < DETAIL_W || bitmap.height < DETAIL_H) return null;
  if (!detailCanvas) {
    detailCanvas = new OffscreenCanvas(DETAIL_W, DETAIL_H);
    detailContext = detailCanvas.getContext('2d', { willReadFrequently: true });
    if (!detailContext) throw new Error('OffscreenCanvas detail context unavailable');
  }
  const planned = cropPlan && Number.isFinite(Number(cropPlan.sx)) && Number.isFinite(Number(cropPlan.sy)) &&
    Number(cropPlan.sw) === DETAIL_W && Number(cropPlan.sh) === DETAIL_H;
  const sx = planned ? Math.round(Number(cropPlan.sx)) : Math.floor((bitmap.width - DETAIL_W) / 2);
  const sy = planned ? Math.round(Number(cropPlan.sy)) : Math.floor((bitmap.height - DETAIL_H) / 2);
  if (sx < 0 || sy < 0 || sx + DETAIL_W > bitmap.width || sy + DETAIL_H > bitmap.height)
    throw new RangeError('invalid native detail crop');
  detailContext.drawImage(bitmap, sx, sy, DETAIL_W, DETAIL_H, 0, 0, DETAIL_W, DETAIL_H);
  return detailContext.getImageData(0, 0, DETAIL_W, DETAIL_H).data;
}

let microCanvas = null, microContext = null;
function microPixelsFromBitmap(bitmap, crop) {
  const side = 320;
  if (!bitmap || bitmap.width < side || bitmap.height < side || !crop ||
      crop.sw !== side || crop.sh !== side || crop.sx < 0 || crop.sy < 0 ||
      crop.sx + side > bitmap.width || crop.sy + side > bitmap.height) return null;
  if (!microCanvas) {
    microCanvas = new OffscreenCanvas(side, side);
    microContext = microCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!microContext) return null;
  microContext.drawImage(bitmap, crop.sx, crop.sy, side, side, 0, 0, side, side);
  return microContext.getImageData(0, 0, side, side).data;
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
    const radarPixels = message.bitmap
      ? radarPixelsFromBitmap(message.bitmap, message.map)
      : message.radarPixels || null;
    const detailEnabled = settings.detailScanEnabled !== false;
    const detailCaptureStarted = performance.now();
    let detailPixels = null;
    let detailCaptureStatus = detailEnabled
      ? (typeof settings.detailCaptureStatus === 'string' ? settings.detailCaptureStatus : 'missing-pixels')
      : 'scan-disabled';
    if (detailEnabled) {
      if (message.bitmap && (message.bitmap.width < DETAIL_W || message.bitmap.height < DETAIL_H)) {
        detailCaptureStatus = 'source-too-small';
      } else {
        try {
          detailPixels = message.bitmap ? detailPixelsFromBitmap(message.bitmap, settings.detailCrop) : message.detailPixels;
          if (detailPixels) detailCaptureStatus = 'captured';
          else if (detailCaptureStatus === 'captured') detailCaptureStatus = 'transfer-missing';
        } catch (error) {
          detailPixels = null;
          detailCaptureStatus = String(error && error.message || error).includes('crop')
            ? 'invalid-crop' : 'read-failed';
        }  /* detail failure must not disable the 192×144 overview */
      }
    }
    let microPixels = null;
    try { microPixels = detailEnabled ? (message.bitmap ? microPixelsFromBitmap(message.bitmap, settings.microCrop) : message.microPixels) : null; }
    catch (_) { microPixels = null; }
    const detailCaptureMs = (Number(settings.detailCaptureMs) || 0) +
      (detailEnabled && message.bitmap ? performance.now() - detailCaptureStarted : 0);
    const result = detector.processFrame({
      pixels,
      radarPixels,
      radarWidth: RADAR_W,
      radarHeight: RADAR_H,
      radarDogThreshold: settings.radarDogThreshold,
      detailPixels,
      microPixels,
      microGridTransform: settings.microGridTransform,
      detailScanEnabled: detailEnabled,
      detailCaptureStatus,
      detailCaptureMs,
      detailGridTransform: settings.detailGridTransform,
      detectionBounds: settings.detectionBounds,
      zoom: settings.zoom,
      radarZoom: settings.radarZoom || settings.zoom,
      nativeDetailZoom: settings.nativeDetailZoom,
      mode: settings.mode,
      distanceMode: settings.distanceMode,
      threshold: settings.threshold,
      glintThreshold: settings.glintThreshold,
      phaseOn: !!message.phaseOn,
      flashAvailable: !!settings.flashAvailable,
      cycleId: settings.cycleId,
      cameraShiftX: settings.cameraShiftX,
      cameraShiftY: settings.cameraShiftY,
      gyroMagnitude: settings.gyroMagnitude,
      gyroAngle: settings.gyroAngle,
      frameTimestamp: settings.frameTimestamp,
      mlEvidence: settings.mlEvidence,
      motionMagnitude: settings.motionMagnitude,
      temporalFilter: settings.temporalFilter === true,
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
