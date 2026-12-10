#!/usr/bin/env node
'use strict';
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const html = fs.readFileSync('site/index.html', 'utf8');
const begin = html.indexOf('  function startCameraFromGesture() {');
const end = html.indexOf('  async function start(camera, initialCameraRequest) {', begin);
assert(begin >= 0 && end > begin, 'camera gesture and fallback functions are present');
const source = html.slice(begin, end);

(async () => {
  let calls = [], started = [];
  const stream = { id: 'camera' };
  const navigator = { mediaDevices: { getUserMedia(constraints) {
    calls.push(constraints); return Promise.resolve(stream);
  } } };
  const context = { navigator, Promise, start(camera, request) { started.push([camera, request]); return request; } };
  vm.createContext(context);
  vm.runInContext(source, context);
  const request = context.startCameraFromGesture();
  assert.strictEqual(calls.length, 1, 'getUserMedia is invoked synchronously before the handler returns');
  assert.strictEqual(started.length, 1);
  assert.strictEqual(started[0][0], true);
  assert.strictEqual(calls[0].video.facingMode.ideal, 'environment');
  assert.strictEqual(calls[0].video.width.ideal, 1280);
  assert.strictEqual(await request, stream);
  assert(html.includes("$('btnGStart').onclick = startCameraFromGesture;"));
  assert(html.includes('sh.onclick = startCameraFromGesture;'));
  assert(html.includes('const acquiredStream = await requestCameraWithFallback(initialCameraRequest,'));
  assert(html.includes('acquiredStream.getTracks().forEach(t => t.stop()); return;'));
  assert(html.includes('const previousStream = stream;'));
  assert(html.includes('video.srcObject = previousStream;'));
  assert(html.includes("if (!S.running || !document.documentElement.hasAttribute('data-akp-lens-debug')) return;\n        const line ="));

  calls = [];
  assert.strictEqual(await context.requestCameraWithFallback(Promise.resolve(stream), () => true), stream);
  assert.strictEqual(calls.length, 0, 'successful first request is not retried');
  const initialError = new Error('constraints rejected'); initialError.name = 'OverconstrainedError';
  assert.strictEqual(await context.requestCameraWithFallback(Promise.reject(initialError), () => true), stream);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].video.facingMode, 'environment');
  assert.strictEqual(calls[0].audio, false);
  assert(!('width' in calls[0].video));
  calls = [];
  await assert.rejects(context.requestCameraWithFallback(Promise.reject(initialError), () => false), /constraints rejected/);
  assert.strictEqual(calls.length, 0, 'cancelled startup cannot prompt for the fallback');
  navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('permission denied'), { name: 'NotAllowedError' }));
  await assert.rejects(context.requestCameraWithFallback(Promise.reject(initialError), () => true), /permission denied/);
  navigator.mediaDevices.getUserMedia = () => { throw new Error('API unavailable'); };
  await assert.rejects(context.startCameraFromGesture(), /API unavailable/);
  console.log('Camera start: synchronous gesture, fallback, cancellation and denial checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
