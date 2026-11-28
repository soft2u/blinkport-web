'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const state = require('../transfer-state.js');
const v1 = require('../protocol.js');
const v2 = require('../protocol-v2.js');
const qrcode = require('../vendor/qrcode.js');
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
async function until(check) { for (let i = 0; i < 100; i++) { if (check()) return; await tick(); } assert.fail('UI did not settle'); }
function harness(secure = true) {
  const elements = new Map(), listeners = new Map(), timeouts = new Map();
  let token = 0, encodes = 0;
  function element(id) {
    if (!elements.has(id)) {
      const events = new Map(), classes = new Set();
      elements.set(id, {
        value: '', textContent: '', hidden: false, disabled: false, files: [], clientWidth: 600,
        style: {setProperty() {}}, scrollIntoView() {}, setAttribute() {},
        classList: {add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
          toggle: (c, on) => on ? classes.add(c) : classes.delete(c)},
        addEventListener: (name, listener) => events.set(name, listener),
        fire: (name, value) => events.get(name)?.(value),
        getContext: () => ({putImageData() {}, fillRect() {}, imageSmoothingEnabled: false})
      });
    }
    return elements.get(id);
  }
  const document = {
    hidden: false, fullscreenElement: null, body: element('body'),
    getElementById: element,
    querySelector: name => element(name),
    addEventListener: (name, listener) => listeners.set(name, listener)
  };
  element('mode').value = 'color4'; element('density').value = '256'; element('fps').value = '4';
  element('ready').hidden = true; element('session-notice').hidden = true;
  const window = {
    isSecureContext: secure, crypto: globalThis.crypto, devicePixelRatio: 1, innerHeight: 900, innerWidth: 1440,
    addEventListener() {}, matchMedia: () => ({matches: false})
  };
  const counted = protocol => ({...protocol, async createSender(...args) { encodes++; return protocol.createSender(...args); }});
  const sandbox = {
    document, window, navigator: {}, console, performance, TextEncoder, Uint8Array,
    QrSendProtocol: counted(v1), QrSendProtocolV2: counted(v2), BlinkPortTransferState: state,
    qrcode, ColorQr: {encode(frames, size) { assert.ok(frames.every(frame => frame.startsWith('QRS2:'))); return {pixels: new Uint32Array(size * size), scale: 5}; }},
    ImageData: class {constructor(width, height) {this.data = new Uint8ClampedArray(width * height * 4);}},
    setTimeout: fn => {const id = ++token; timeouts.set(id, fn); return id;},
    clearTimeout: id => timeouts.delete(id), requestAnimationFrame: fn => fn(),
    getComputedStyle: () => ({paddingLeft: '12', paddingRight: '12', paddingTop: '12', paddingBottom: '12'})
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8'), sandbox);
  return {element, document, listeners, timeouts, get encodes() {return encodes;}};
}

test('sample click prepares real QRS2 data and starts immediately; pause and resume retain it', async () => {
  const h = harness();
  await h.element('try-sample').fire('click');
  assert.equal(h.element('file-name').textContent, 'blinkport-sample.txt');
  assert.match(h.element('file-detail').textContent, /4 colors · Robust/);
  assert.equal(h.element('toggle').textContent, 'Pause transfer');
  assert.equal(h.timeouts.size, 1);
  h.element('toggle').fire('click');
  assert.equal(h.element('toggle').textContent, 'Resume transfer');
  assert.equal(h.timeouts.size, 0);
  h.element('toggle').fire('click');
  assert.equal(h.encodes, 1);
  assert.equal(h.element('sender-state').textContent, 'Transmitting');
});

test('mode and density changes rebuild the prepared file, stop animation, and show a new-session notice', async () => {
  const h = harness();
  await h.element('try-sample').fire('click');
  h.element('mode').value = 'mono';
  h.element('mode').fire('change');
  assert.equal(h.element('ready').hidden, true);
  assert.equal(h.element('toggle').disabled, true);
  assert.equal(h.timeouts.size, 0);
  h.element('density').value = '1024';
  h.element('density').fire('change');
  await until(() => !h.element('ready').hidden);
  assert.match(h.element('file-detail').textContent, /Black & white · Dense/);
  assert.equal(h.element('toggle').textContent, 'Start transfer');
  assert.equal(h.element('session-notice').hidden, false);
  assert.match(h.element('session-notice').textContent, /New transfer/);
  assert.equal(h.timeouts.size, 0);
});

test('display speed is applied without re-encoding or changing session notice', async () => {
  const h = harness();
  await h.element('try-sample').fire('click');
  h.element('fps').value = '8'; h.element('fps').fire('input');
  assert.equal(h.encodes, 1);
  assert.match(h.element('config-summary').textContent, /8 fps/);
  assert.equal(h.element('fps-value').textContent, '8 frames / second');
  assert.equal(h.element('session-notice').hidden, true);
  assert.equal(h.timeouts.size, 1);
});

test('a one-frame transfer has singular copy and replacement copy is conditional on receiver state', async () => {
  const h = harness();
  await h.element('try-sample').fire('click');
  h.element('density').value = '1024'; h.element('density').fire('change');
  await until(() => !h.element('ready').hidden);
  assert.match(h.element('file-detail').textContent, / · 1 frame · /);
  await h.element('try-sample').fire('click');
  assert.equal(h.element('session-notice').textContent, 'If the receiver is already receiving another file, choose New transfer.');
});

test('unsupported HTTPS context disables every payload entry point', () => {
  const h = harness(false);
  for (const id of ['try-sample', 'file', 'prepare-text']) assert.equal(h.element(id).disabled, true);
  assert.equal(h.element('environment-warning').hidden, false);
  h.element('try-sample').fire('click');
  assert.equal(h.encodes, 0);
});

test('backgrounding pauses without auto-resume', async () => {
  const h = harness();
  await h.element('try-sample').fire('click');
  h.document.hidden = true; h.listeners.get('visibilitychange')();
  assert.equal(h.timeouts.size, 0);
  assert.match(h.element('play-status').textContent, /background/);
  h.document.hidden = false; h.listeners.get('visibilitychange')();
  assert.equal(h.timeouts.size, 0);
});

test('invalid metadata is reported in English and cannot resume an older payload', async () => {
  const h = harness();
  await h.element('try-sample').fire('click');
  h.element('file').files = [{size: 1, name: '../bad.bin', type: 'application/octet-stream',
    arrayBuffer: async () => new Uint8Array([1]).buffer}];
  h.element('file').fire('change');
  await until(() => h.element('message').textContent !== '');
  assert.match(h.element('message').textContent, /file name contains unsupported characters/);
  assert.equal(h.element('ready').hidden, true);
  assert.equal(h.element('toggle').disabled, true);
  assert.equal(h.timeouts.size, 0);
});

test('oversized selection clears the old sender before reading the rejected file', async () => {
  const h = harness();
  await h.element('try-sample').fire('click');
  let read = false;
  h.element('file').files = [{size: state.MAX_BYTES + 1, arrayBuffer: async () => {read = true;}}];
  h.element('file').fire('change');
  assert.equal(read, false);
  assert.equal(h.element('ready').hidden, true);
  assert.match(h.element('message').textContent, /16 MiB/);
  assert.equal(h.timeouts.size, 0);
});
