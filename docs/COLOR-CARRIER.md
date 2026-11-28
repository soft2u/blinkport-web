# QRS2 color carrier

This carrier combines two or three standard QR symbols into one RGB image. The [QRS2 transport](PROTOCOL-V2.md) remains responsible for envelope validation, CRC32, shard recovery, and the complete-file SHA-256 check. Optical decoding or high color-classification confidence never substitutes for transport validation.

This repository provides the JavaScript encoder and renderer. It does not include a camera or receiver implementation.

## JavaScript API

Load `vendor/qrcode.js` followed by `color-qr.js` in a browser to obtain `window.ColorQr`. In Node.js, use `require('./color-qr.js')` from the repository root:

```js
const ColorQr = require('./color-qr.js');
const image = ColorQr.encode([frameA, frameB], 640);
// In a browser:
const telemetry = ColorQr.render(canvas, [frameA, frameB], 640);
```

`encode` accepts exactly two or three ASCII strings beginning with `QRS2:`. These strings should be complete envelopes produced by the transport encoder; checking the prefix alone is not transport validation. The requested square image size must be an integer from 1 through 4096 pixels. The complete symbol must fit at a scale of at least two pixels per module, or encoding throws an error. This is a representation minimum, not a promise that a camera can distinguish its colors.

The returned object is `{width, height, pixels: Uint32Array, dimension, version, scale, planes}`. Pixels are packed unsigned ARGB values, not platform-dependent byte arrays. `dimension` is the QR matrix width in modules, excluding the outer border; `planes` is 2 or 3.

`render` returns the same metadata without the pixel array, plus `renderMilliseconds`. If its size is omitted, it uses `canvas.width`, or 640 when that width is zero. Canvas interpolation is disabled. The application should preserve integer device-pixel module scaling and avoid fractional CSS resampling or cropping.

## Symbols and palette

Each layer is a standard QR symbol using error-correction level **M**, with the QRS2 ASCII envelope supplied in Byte mode. The encoder determines the smallest QR version that can fit every layer and then forces that common version for all layers. Mask selection is independent for each layer; another compatible encoder does not need to choose the same masks.

Finder, timing, alignment, and version patterns are common and neutral. Format bits may have different colors because each layer's format includes its mask; these bits must not be overwritten with neutral values.

| Mode | Red channel | Green channel | Blue channel | Data colors |
| --- | --- | --- | --- | --- |
| Two layers | Frame 0 | Frame 1 | Frame 1 | Black, red, cyan, white |
| Three layers | Frame 0 | Frame 1 | Frame 2 | All eight RGB cube corners |

A dark QR module maps to channel value **24**; a light module maps to **232**. The palette index is `(R_high ? 4 : 0) | (G_high ? 2 : 0) | (B_high ? 1 : 0)`. Background pixels use `(232,232,232)`. The constants exposed by the module are `LOW=24`, `HIGH=232`, and `BORDER_MODULES=10`.

In two-layer mode, the duplicated green/blue bits yield palette indices `{0,3,4,7}` for data. The calibration bands still contain all eight palette colors.

## Calibration geometry

Coordinate `(0,0)` is the upper-left outer corner of the QR matrix before its first module. The first module center is `(0.5,0.5)`. For a `d × d` QR matrix:

- The outer border is 10 modules on every side.
- There are eight calibration patches above and eight below the matrix.
- Patch index `i`, from 0 through 7, has center `x = d * (i + 0.5) / 8`.
- Vertical patch centers are `y = -7` and `y = d + 7`.
- Each patch measures 3 × 3 modules.
- Patch colors run from palette index 0 through 7, left to right, in both bands.
- At least 5.5 light modules separate a patch from the matrix. The required four-module QR quiet zone remains clear.

For requested pixel size P, integer scale is `s = floor(P / (d + 20))`. The QR matrix origin, in pixels, is:

```text
origin = floor((P - (d + 20) * s) / 2) + 10 * s
```

Each module fills a `s × s` square. Unused space is distributed by centering; the matrix is not stretched to fill the image.

For a patch centered at module coordinate `(x,y)`, its pixel bounds are exactly:

```text
left   = floor(origin + (x - 1.5) * s + 0.5)
top    = floor(origin + (y - 1.5) * s + 0.5)
width  = 3 * s
height = 3 * s
```

The complete image, including both calibration bands and the entire quiet zone, must remain visible to the receiving camera.

## Receiver guidance

A compatible receiver can detect the shared neutral QR geometry from luminance, reconstruct the projective mapping, and sample the known calibration patch positions. It can use the observed color prototypes to classify modules into channel bits and decode each channel's standard QR symbol. Duplicate recovered texts, including the identical green/blue layer in two-layer mode, should be deduplicated before counting progress.

One calibration strategy samples nine points per patch, interpolates the upper/lower RGB prototypes for each QR row, and samples the module center plus four axial offsets of ±0.16 modules. Each module is classified against the nearest prototype. This describes a decoding strategy; the interoperable on-screen format is defined by the symbols, palette, and geometry above.

A receiver should reject a collapsed or missing calibration rather than silently assuming ideal colors. A four-color receiver may use the separable subset `{0,3,4,7}` even when all eight colors cannot be distinguished. Successful decoding of a monochrome QR from luminance is a separate fallback; it is not proof that the color layers were decoded.

A recovered text must still pass the QRS2 transport's structure, metadata, CRC32, and session checks. Partial optical recovery contributes only the successfully decoded layers. Missing layers remain erasures. A complete file is available only after its SHA-256 check succeeds.

## Checks and limits

Run from the repository root:

```sh
node tests/color-qr.test.js
```

The JavaScript tests cover two and three layers, common dimensions, neutral finder patterns, calibration positions and palette, canvas rendering, and input validation. These synthetic checks do not establish physical camera throughput.

A colored image does not automatically double or triple useful throughput. Its 10-module border occupies more space than the monochrome quiet zone. Chroma subsampling such as YUV 4:2:0, blur, glare, clipping, focus, and camera color processing can reduce color separation. Interpolating upper/lower calibration models vertical variation; it does not compensate for arbitrary horizontal changes or local reflections.

The QR generator is the bundled `qrcode-generator` 1.4.4 by Kazuhiko Arase. Its original [MIT license](../vendor/LICENSE) and [provenance](../vendor/PROVENANCE.txt) are preserved.