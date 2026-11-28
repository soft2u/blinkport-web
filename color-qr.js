(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./vendor/qrcode.js'));
  } else {
    root.ColorQr = factory(root.qrcode);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (qrcode) {
  'use strict';
  const LOW = 24, HIGH = 232, BORDER = 10, OFFSET = 7;

  function palette(index) {
    return (0xff000000 | ((index & 4 ? HIGH : LOW) << 16)
      | ((index & 2 ? HIGH : LOW) << 8) | (index & 1 ? HIGH : LOW)) >>> 0;
  }

  function build(frames, pixelSize) {
    if (!Array.isArray(frames) || (frames.length !== 2 && frames.length !== 3)) {
      throw new Error('Color QR requires two or three frames');
    }
    if (!Number.isInteger(pixelSize) || pixelSize < 1 || pixelSize > 4096) {
      throw new Error('Image size must be between 1 and 4096');
    }
    if (typeof qrcode !== 'function') throw new Error('QR generator is not loaded');
    let version = 1;
    frames.forEach(text => {
      if (typeof text !== 'string' || !text.startsWith('QRS2:') || text.length <= 5
          || /[^\x00-\x7f]/.test(text)) throw new Error('Expected a QRS2 ASCII frame');
      const probe = qrcode(0, 'M');
      probe.addData(text, 'Byte');
      probe.make();
      version = Math.max(version, (probe.getModuleCount() - 17) / 4);
    });
    const layers = frames.map(text => {
      const qr = qrcode(version, 'M');
      qr.addData(text, 'Byte');
      qr.make();
      return qr;
    });
    if (layers.length === 2) layers.push(layers[1]);
    const dimension = layers[0].getModuleCount();
    const totalModules = dimension + BORDER * 2;
    const scale = Math.floor(pixelSize / totalModules);
    if (scale < 2) throw new Error('Color QR needs at least two pixels per module; reduce density or enlarge it');
    const origin = Math.floor((pixelSize - totalModules * scale) / 2) + BORDER * scale;
    return {layers, dimension, version, scale, origin, planes: frames.length};
  }

  function encode(frames, pixelSize) {
    const layout = build(frames, pixelSize);
    const {layers, dimension, version, scale, origin, planes} = layout;
    const pixels = new Uint32Array(pixelSize * pixelSize);
    pixels.fill(palette(7));
    function fill(left, top, width, height, color) {
      if (left < 0 || top < 0 || left + width > pixelSize || top + height > pixelSize) {
        throw new Error('Calibration patch outside image');
      }
      for (let y = top; y < top + height; y++) {
        pixels.fill(color, y * pixelSize + left, y * pixelSize + left + width);
      }
    }
    for (let y = 0; y < dimension; y++) {
      for (let x = 0; x < dimension; x++) {
        const color = (!layers[0].isDark(y, x) ? 4 : 0)
          | (!layers[1].isDark(y, x) ? 2 : 0)
          | (!layers[2].isDark(y, x) ? 1 : 0);
        fill(origin + x * scale, origin + y * scale, scale, scale, palette(color));
      }
    }
    for (let color = 0; color < 8; color++) {
      const x = dimension * (color + .5) / 8;
      for (const y of [-OFFSET, dimension + OFFSET]) {
        fill(Math.floor(origin + (x - 1.5) * scale + .5),
          Math.floor(origin + (y - 1.5) * scale + .5), 3 * scale, 3 * scale, palette(color));
      }
    }
    return {width: pixelSize, height: pixelSize, pixels, dimension, version, scale, planes};
  }

  function render(canvas, frames, pixelSize) {
    if (!canvas || typeof canvas.getContext !== 'function') throw new Error('Canvas is required');
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const result = encode(frames, pixelSize === undefined ? (canvas.width || 640) : pixelSize);
    if (canvas.width !== result.width) canvas.width = result.width;
    if (canvas.height !== result.height) canvas.height = result.height;
    const context = canvas.getContext('2d', {alpha: false});
    if (!context) throw new Error('2D canvas is unavailable');
    context.imageSmoothingEnabled = false;
    if (canvas.style) canvas.style.imageRendering = 'pixelated';
    const image = context.createImageData(result.width, result.height);
    for (let i = 0; i < result.pixels.length; i++) {
      const color = result.pixels[i];
      image.data[i * 4] = (color >>> 16) & 255;
      image.data[i * 4 + 1] = (color >>> 8) & 255;
      image.data[i * 4 + 2] = color & 255;
      image.data[i * 4 + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {width: result.width, height: result.height, dimension: result.dimension,
      version: result.version, scale: result.scale, planes: result.planes,
      renderMilliseconds: end - start};
  }

  return Object.freeze({encode, render, LOW, HIGH, BORDER_MODULES: BORDER});
}));
