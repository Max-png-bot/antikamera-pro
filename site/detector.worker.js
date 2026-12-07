/* Opt-in optical frame worker. No Worker result is used as ROI/gyro evidence
   for classification; the existing detector output remains the classifier input. */
importScripts('./detector-core.js', './detector-frame-core.js');

const detector = self.AKPDetectorCore.createRunner();
const frames = self.AKPFrameCore.createFrameRunner(detector);

function reportError(id, error) {
  self.postMessage({ type: 'ERROR', id, error: String(error && error.message || error || 'worker error') });
}

self.onmessage = function (event) {
  const message = event.data || {};
  if (message.type === 'PROCESS_FRAME') {
    try {
      const result = frames.beginFrame(message.bitmap, message);
      self.postMessage(result, [result.pixels]);
    } catch (error) {
      frames.abortFrame(message.id);
      try { if (message.bitmap && message.bitmap.close) message.bitmap.close(); } catch (e) {}
      reportError(message.id, error);
    }
    return;
  }
  if (message.type === 'AUGMENT_FRAME') {
    try {
      self.postMessage(frames.augmentFrame(message));
    } catch (error) {
      frames.abortFrame(message.id);
      reportError(message.id, error);
    }
    return;
  }
  if (message.type === 'CANCEL_FRAME') {
    frames.abortFrame(message.id);
  }
};
