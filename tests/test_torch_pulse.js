'use strict';
const assert = require('assert');
const { createPulseScheduler, DEFAULT_PHASE_MS } = require('../site/torch-pulse.js');

(async () => {
  assert.strictEqual(DEFAULT_PHASE_MS, 180);
  const pendingTimers = [];
  const phases = [], inFlight = [];
  let now = 0, active = true, resolvePhase;
  const scheduler = createPulseScheduler({
    phaseMs: 180,
    now: () => now,
    schedule: callback => { pendingTimers.push(callback); return pendingTimers.length; },
    cancel: handle => { pendingTimers[handle - 1] = null; },
    isActive: () => active,
    setPhase: phase => new Promise(resolve => {
      phases.push(phase); inFlight.push(true); resolvePhase = () => { inFlight.pop(); resolve(true); };
    })
  });
  scheduler.start(true);
  await Promise.resolve();
  assert.deepStrictEqual(phases, [true]);
  assert.strictEqual(inFlight.length, 1, 'first apply is in flight');
  assert.strictEqual(pendingTimers.length, 0, 'next phase is not scheduled before apply settles');
  resolvePhase();
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual(pendingTimers.length, 1);
  now = 180;
  const next = pendingTimers.shift();
  next();
  await Promise.resolve();
  assert.deepStrictEqual(phases, [true, false]);
  assert.strictEqual(inFlight.length, 1, 'phases remain serialized');
  resolvePhase();
  await Promise.resolve();
  active = false;
  scheduler.stop();
  console.log('torch pulse scheduler: 180 ms phases and serialized ON/OFF apply order passed');
})().catch(error => { console.error(error); process.exit(1); });
