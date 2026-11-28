'use strict';
const assert = require('node:assert/strict');
const ColorQr = require('../color-qr.js');

for (const count of [2, 3]) {
  const frames = Array.from({length: count}, (_, i) =>
    'QRS2:' + Buffer.alloc(70 + i * 120, 31 + i).toString('base64url'));
  const image = ColorQr.encode(frames, 640);
  assert.equal(image.width, 640);
  assert.equal(image.height, 640);
  assert.equal(image.pixels.length, 640 * 640);
  assert.equal(image.planes, count);
  assert.equal(image.dimension, image.version * 4 + 17);
  assert.ok(image.scale >= 2);
  const origin = Math.floor((640 - (image.dimension + 20) * image.scale) / 2) + 10 * image.scale;
  const at = (x, y) => image.pixels[Math.floor(y) * 640 + Math.floor(x)] >>> 0;
  const palette = i => (0xff000000 | ((i & 4 ? 232 : 24) << 16)
    | ((i & 2 ? 232 : 24) << 8) | (i & 1 ? 232 : 24)) >>> 0;
  for (let i = 0; i < 8; i++) {
    for (const y of [-7, image.dimension + 7]) {
      assert.equal(at(origin + image.dimension * (i + .5) / 8 * image.scale,
        origin + y * image.scale), palette(i));
    }
  }
  // Finder markers must stay neutral, regardless of the payload or selected mask.
  for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
    const pixel = at(origin + (x + .5) * image.scale, origin + (y + .5) * image.scale);
    assert.equal((pixel >>> 16) & 255, (pixel >>> 8) & 255);
    assert.equal((pixel >>> 8) & 255, pixel & 255);
  }
  if (count === 2) {
    for (let y = 0; y < image.dimension; y++) for (let x = 0; x < image.dimension; x++) {
      const pixel = at(origin + (x + .5) * image.scale, origin + (y + .5) * image.scale);
      assert.equal((pixel >>> 8) & 255, pixel & 255);
    }
  }
}

let painted = null;
const context = {
  createImageData: (width, height) => ({data: new Uint8ClampedArray(width * height * 4)}),
  putImageData: image => { painted = image; }
};
const canvas = {width: 640, height: 640, style: {}, getContext: () => context};
const stats = ColorQr.render(canvas, ['QRS2:first', 'QRS2:second']);
assert.equal(stats.planes, 2);
assert.equal(stats.width, 640);
assert.equal(context.imageSmoothingEnabled, false);
assert.equal(canvas.style.imageRendering, 'pixelated');
assert.equal(painted.data[3], 255);
assert.throws(() => ColorQr.encode(['QRS2:a'], 640));
assert.throws(() => ColorQr.encode(['QRS2:a', 'QRS2:ș'], 640));
assert.throws(() => ColorQr.encode(['QRS1:a', 'QRS2:b'], 640));
assert.throws(() => ColorQr.encode(['QRS2:a', 'QRS2:b'], 30));
console.log('Color QR JavaScript tests passed (2/3 planes, patches, neutral finders, rendering, validation).');
