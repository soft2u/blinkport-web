'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createController, MAX_BYTES} = require('../transfer-state.js');
const v1 = require('../protocol.js');
const v2 = require('../protocol-v2.js');
const input = name => ({data: new Uint8Array([1, 2, 3]), fileName: name || 'a.bin', mimeType: 'application/octet-stream'});
const config = (density = 256, mode = 'color4') => ({density, mode});
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; }

test('settings invalidate an existing sender synchronously and publish the captured new configuration', async () => {
  const states = [];
  const c = createController({buildSender: async (data, settings) => ({fileName: data.fileName, settings}), onState: state => states.push(state)});
  assert.equal(await c.setSource(input(), config()), true);
  const old = c.getState().sender;
  const updating = c.configure(config(1024, 'mono'));
  assert.equal(c.getState().phase, 'building');
  assert.equal(c.getState().sender, null);
  assert.equal(await updating, true);
  assert.notEqual(c.getState().sender, old);
  assert.deepEqual(c.getState().sender.settings, config(1024, 'mono'));
  assert.equal(c.getState().reason, 'settings');
  assert.equal(states.filter(state => state.phase === 'ready').length, 2);
});

test('rapid reconfiguration skips obsolete work and permits only one active encoder', async () => {
  const gate = deferred(), entered = [], ready = [];
  let active = 0, maximum = 0;
  const c = createController({buildSender: async (data, settings) => {
    entered.push(settings); active++; maximum = Math.max(maximum, active);
    if (entered.length === 1) await gate.promise;
    active--; return {settings};
  }, onState: state => { if (state.phase === 'ready') ready.push(state.sender.settings); }});
  const first = c.setSource(input(), config());
  await tick();
  const second = c.configure(config(512, 'color8'));
  await tick();
  const third = c.configure(config(1024, 'mono'));
  await tick();
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second, third]), [false, false, true]);
  assert.equal(maximum, 1);
  assert.deepEqual(entered, [config(), config(1024, 'mono')]);
  assert.deepEqual(ready, [config(1024, 'mono')]);
});

test('a newer chosen file is not blocked by an older pending file read', async () => {
  const slow = deferred();
  const c = createController({buildSender: async source => ({fileName: source.fileName})});
  const old = c.setSource(slow.promise, config());
  assert.equal(await c.setSource(input('new.bin'), config(512)), true);
  slow.resolve(input('old.bin'));
  assert.equal(await old, false);
  assert.equal(c.getState().sender.fileName, 'new.bin');
});

test('settings made during a file read are used when the read finishes', async () => {
  const reading = deferred(), used = [];
  const c = createController({buildSender: async (source, settings) => { used.push(settings); return {settings}; }});
  const first = c.setSource(reading.promise, config());
  const latest = c.configure(config(512, 'legacy'));
  reading.resolve(input());
  assert.deepEqual(await Promise.all([first, latest]), [false, true]);
  assert.deepEqual(used, [config(512, 'legacy')]);
});

test('a stale encoder failure cannot replace a newer success', async () => {
  const gate = deferred(); let calls = 0;
  const c = createController({buildSender: async (_, settings) => {
    calls++;
    if (calls === 1) { await gate.promise; throw new Error('obsolete error'); }
    return {settings};
  }});
  const old = c.setSource(input(), config());
  await tick();
  const latest = c.configure(config(512));
  gate.resolve();
  assert.deepEqual(await Promise.all([old, latest]), [false, true]);
  assert.equal(c.getState().phase, 'ready');
  assert.equal(c.getState().error, null);
});

test('a failed preparation has no active sender and can recover with the retained source', async () => {
  let fail = false;
  const c = createController({buildSender: async source => { if (fail) throw new Error('failure'); return {fileName: source.fileName}; }});
  await c.setSource(input('retained.bin'), config());
  fail = true;
  assert.equal(await c.configure(config(512)), false);
  assert.equal(c.getState().phase, 'error'); assert.equal(c.getState().sender, null);
  fail = false;
  assert.equal(await c.configure(config(256)), true);
  assert.equal(c.getState().sender.fileName, 'retained.bin');
});

test('clear prevents pending completion from restoring a sender', async () => {
  const gate = deferred();
  const c = createController({buildSender: async () => { await gate.promise; return {}; }});
  const pending = c.setSource(input(), config());
  await tick(); c.clear(); gate.resolve();
  assert.equal(await pending, false);
  assert.equal(c.getState().phase, 'empty'); assert.equal(c.getState().sender, null);
});

test('retained source bytes are immutable and oversized or invalid sources never reach an encoder', async () => {
  const seen = [];
  const c = createController({buildSender: async source => { seen.push([...source.data]); return {}; }});
  const original = input();
  await c.setSource(original, config());
  original.data.fill(99);
  await c.configure(config(512));
  assert.deepEqual(seen, [[1, 2, 3], [1, 2, 3]]);
  assert.equal(await c.setSource({data: new Uint8Array(MAX_BYTES + 1)}, config()), false);
  assert.equal(await c.setSource({data: 'invalid'}, config()), false);
  assert.equal(seen.length, 2);
  assert.equal(c.getState().sender, null);
  await assert.rejects(c.configure({mode: 'fountain', density: 64}));
});

test('real wire encoders rebuild chunk sizes and independent sessions without changing file integrity', async () => {
  const c = createController({buildSender: (source, settings) => (settings.mode === 'legacy' ? v1 : v2)
    .createSender(source.data, source.fileName, source.mimeType, settings.density)});
  const data = Uint8Array.from({length: 5003}, (_, i) => i % 251);
  await c.setSource({data, fileName: 'café.bin', mimeType: 'application/octet-stream'}, config());
  const hash = c.getState().sender.sha256Hex;
  const sessions = new Set();
  for (const mode of ['color4', 'color8', 'mono', 'legacy']) {
    for (const density of [256, 512, 1024]) {
      assert.equal(await c.configure(config(density, mode)), true);
      const sender = c.getState().sender;
      assert.equal(sender.sha256Hex, hash);
      assert.equal(sender.fileName, 'café.bin');
      const frame = sender.frameAt(0);
      assert.equal(frame.slice(0, 5), mode === 'legacy' ? 'QRS1:' : 'QRS2:');
      const bytes = Buffer.from(frame.slice(5), 'base64url');
      if (mode !== 'legacy') assert.equal(bytes.readUInt16BE(21), density);
      const session = bytes.subarray(1, 17).toString('hex');
      assert.ok(!sessions.has(session)); sessions.add(session);
    }
  }
});