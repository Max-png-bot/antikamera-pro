/* Serialized torch phase scheduler. It never starts the next phase until the
   previous applyConstraints promise has settled, which is required by mobile
   camera drivers. The browser/device still decides whether the torch works. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AKPPulseScheduler = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const DEFAULT_PHASE_MS = 180;

  function createPulseScheduler(options = {}) {
    const setPhase = typeof options.setPhase === 'function' ? options.setPhase : async () => false;
    const isActive = typeof options.isActive === 'function' ? options.isActive : () => true;
    const onApplied = typeof options.onApplied === 'function' ? options.onApplied : () => {};
    const now = typeof options.now === 'function' ? options.now : () =>
      (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    const schedule = typeof options.schedule === 'function' ? options.schedule : setTimeout;
    const cancel = typeof options.cancel === 'function' ? options.cancel : clearTimeout;
    const phaseMs = Math.max(150, Math.min(200, Number(options.phaseMs) || DEFAULT_PHASE_MS));
    let token = 0, timer = null, running = false, nextPhase = true, applied = 0;

    async function tick(myToken) {
      if (!running || myToken !== token || !isActive()) return;
      const phase = nextPhase;
      nextPhase = !nextPhase;
      const started = now();
      let result;
      try { result = await setPhase(phase); }
      catch (_) { result = false; }
      if (!running || myToken !== token || !isActive() || result === false) return;
      applied++;
      let elapsed = now() - started;
      if (!Number.isFinite(elapsed) || elapsed < 0) elapsed = 0;
      onApplied({ phase, elapsedMs: elapsed, count: applied });
      if (!running || myToken !== token || !isActive()) return;
      timer = schedule(() => { timer = null; tick(myToken); }, phaseMs);
    }

    return {
      phaseMs,
      start(initialPhase = true) {
        this.stop();
        running = true; token++;
        nextPhase = !!initialPhase;
        applied = 0;
        tick(token);
      },
      stop() {
        running = false; token++;
        if (timer !== null) { cancel(timer); timer = null; }
      },
      get running() { return running; },
      get applied() { return applied; }
    };
  }

  return { DEFAULT_PHASE_MS, createPulseScheduler };
});
