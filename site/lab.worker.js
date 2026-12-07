/* Experimental lab worker: candidate generation, filters and tracking stay off the UI thread. */
importScripts('./lab-core.js');

const detector = self.AKPLabDetectorCore.createDetector();

self.onmessage = function (event) {
  const message = event.data || {};
  if (message.type === 'RESET') {
    detector.reset();
    self.postMessage({ type: 'RESET_DONE', id: message.id || 0 });
    return;
  }
  if (message.type !== 'FRAME') return;
  try {
    const result = detector.processFrame(message);
    self.postMessage({ type: 'FRAME_RESULT', id: message.id, result });
  } catch (error) {
    self.postMessage({ type: 'FRAME_ERROR', id: message.id,
      error: String(error && error.message || error || 'lab worker error') });
  }
};
