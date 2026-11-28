(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QrSendProtocolV2 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_FILE_SIZE = 16 * 1024 * 1024;
  const DEFAULT_CHUNK_SIZE = 512;
  const DATA_SHARDS_PER_GROUP = 16;
  const PARITY_SHARDS_PER_FULL_GROUP = 8;
  const INTERLEAVE_GROUPS = 4;
  const MAX_CACHED_PARITY_GROUPS = 4;
  const encoder = new TextEncoder();
  const exp = new Uint8Array(512), log = new Uint8Array(256), multiplication = new Uint8Array(65536);
  const generators = new Map();
  let value = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = value; log[value] = i;
    value <<= 1;
    if (value & 256) value ^= 0x11d;
  }
  for (let i = 255; i < exp.length; i++) exp[i] = exp[i - 255];
  for (let a = 1; a < 256; a++) for (let b = 1; b < 256; b++) multiplication[a * 256 + b] = exp[log[a] + log[b]];
  const multiply = (a, b) => multiplication[a * 256 + b];
  function invert(input) {
    const size = input.length;
    const work = input.map((row, i) => {
      const result = new Uint8Array(size * 2); result.set(row); result[size + i] = 1; return result;
    });
    for (let column = 0; column < size; column++) {
      let pivot = column;
      while (pivot < size && !work[pivot][column]) pivot++;
      if (pivot === size) throw new Error('Matrice Reed-Solomon singulară.');
      [work[column], work[pivot]] = [work[pivot], work[column]];
      const inverse = exp[255 - log[work[column][column]]];
      for (let j = 0; j < size * 2; j++) work[column][j] = multiply(work[column][j], inverse);
      for (let row = 0; row < size; row++) if (row !== column) {
        const factor = work[row][column];
        if (!factor) continue;
        for (let j = 0; j < size * 2; j++) work[row][j] ^= multiply(factor, work[column][j]);
      }
    }
    return work.map(row => row.slice(size));
  }
  function generator(k, r) {
    const key = k * 16 + r;
    if (generators.has(key)) return generators.get(key);
    const vandermonde = Array.from({length: k + r}, (_, row) => {
      const result = new Uint8Array(k); let power = 1;
      for (let column = 0; column < k; column++) { result[column] = power; power = multiply(power, row); }
      return result;
    });
    const inverse = invert(vandermonde.slice(0, k));
    const result = vandermonde.map(row => {
      const coefficients = new Uint8Array(k);
      for (let column = 0; column < k; column++) {
        for (let i = 0; i < k; i++) coefficients[column] ^= multiply(row[i], inverse[i][column]);
      }
      return coefficients;
    });
    generators.set(key, result); // Only sixteen K values and their fixed R are used.
    return result;
  }
  function encodeParity(data, r) {
    const k = data.length, size = data[0].length, matrix = generator(k, r);
    return Array.from({length: r}, (_, parityIndex) => {
      const output = new Uint8Array(size), coefficients = matrix[k + parityIndex];
      for (let shard = 0; shard < k; shard++) {
        const coefficient = coefficients[shard];
        if (!coefficient) continue;
        const tableOffset = coefficient * 256, input = data[shard];
        for (let offset = 0; offset < size; offset++) output[offset] ^= multiplication[tableOffset + input[offset]];
      }
      return output;
    });
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let crc = n;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ crc >>> 1 : crc >>> 1;
    crcTable[n] = crc >>> 0;
  }
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8;
    return (crc ^ 0xffffffff) >>> 0;
  }
  function fileNameBytes(name) {
    if (typeof name !== 'string' || !name || name.length > 255 || name === '.' || name === '..'
        || /[\/\\\u0000-\u001f\u007f-\u009f]/.test(name)) throw new Error('Nume de fișier invalid.');
    for (let i = 0; i < name.length; i++) {
      const value = name.charCodeAt(i);
      if (value >= 0xd800 && value <= 0xdbff) {
        const next = name.charCodeAt(++i);
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('Nume Unicode invalid.');
      } else if (value >= 0xdc00 && value <= 0xdfff) throw new Error('Nume Unicode invalid.');
    }
    const result = encoder.encode(name);
    if (result.length > 255) throw new Error('Numele depășește 255 octeți UTF-8.');
    return result;
  }
  function mimeBytes(mime) {
    if (typeof mime !== 'string' || mime.length > 127
        || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+\/[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(mime)) {
      throw new Error('Tip MIME invalid; folosește tip/subtip fără parametri.');
    }
    return encoder.encode(mime);
  }
  function base64Url(bytes) {
    let result = '';
    for (const byte of bytes) result += String.fromCharCode(byte);
    return btoa(result).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function address(frameIndex, dataCount) {
    const total = dataCount + Math.ceil(dataCount / 2);
    if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= total) throw new RangeError('Indice de cadru invalid.');
    const groups = Math.ceil(dataCount / 16), fullWindows = Math.floor((groups - 1) / 4), fullPrefix = fullWindows * 96;
    if (frameIndex < fullPrefix) return {group: Math.floor(frameIndex / 96) * 4 + frameIndex % 4, shard: Math.floor(frameIndex % 96 / 4)};
    let offset = frameIndex - fullPrefix;
    for (let shard = 0; shard < 24; shard++) for (let group = fullWindows * 4; group < groups; group++) {
      const k = Math.min(16, dataCount - group * 16);
      if (shard < k + Math.ceil(k / 2) && offset-- === 0) return {group, shard};
    }
    throw new Error('Mapare interleave invalidă.');
  }
  async function createSender(input, fileName, mimeType, chunkSize = DEFAULT_CHUNK_SIZE) {
    if (!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) throw new TypeError('Datele trebuie să fie Uint8Array sau ArrayBuffer.');
    if (input.byteLength > MAX_FILE_SIZE) throw new Error('Fișierul depășește 16 MiB.');
    if (![256, 512, 768, 1024].includes(chunkSize)) throw new Error('Fragmentul trebuie să aibă 256, 512, 768 sau 1024 octeți.');
    const name = fileNameBytes(fileName), mime = mimeBytes(mimeType);
    if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
      throw new Error('Verificarea necesită Web Crypto. Deschide pagina prin HTTPS sau localhost, într-un browser actual.');
    }
    const data = new Uint8Array(input instanceof ArrayBuffer ? new Uint8Array(input) : input);
    const sha256 = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data));
    const session = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const dataShardCount = Math.max(1, Math.ceil(data.length / chunkSize));
    const parityShardCount = Math.ceil(dataShardCount / 2), groupCount = Math.ceil(dataShardCount / 16);
    const frameCount = dataShardCount + parityShardCount;
    const parityCache = new Map();
    function dataShard(globalIndex) {
      const result = new Uint8Array(chunkSize);
      result.set(data.subarray(globalIndex * chunkSize, (globalIndex + 1) * chunkSize));
      return result;
    }
    function parityFor(group) {
      if (parityCache.has(group)) {
        const cached = parityCache.get(group); parityCache.delete(group); parityCache.set(group, cached); return cached;
      }
      const k = Math.min(16, dataShardCount - group * 16), r = Math.ceil(k / 2);
      const parity = encodeParity(Array.from({length: k}, (_, i) => dataShard(group * 16 + i)), r);
      parityCache.set(group, parity);
      if (parityCache.size > MAX_CACHED_PARITY_GROUPS) parityCache.delete(parityCache.keys().next().value);
      return parity;
    }
    function frameAt(index) {
      const {group, shard} = address(index, dataShardCount);
      const k = Math.min(16, dataShardCount - group * 16), r = Math.ceil(k / 2);
      const payload = shard < k ? dataShard(group * 16 + shard) : parityFor(group)[shard - k];
      const bytes = new Uint8Array(72 + name.length + mime.length + chunkSize + 4);
      const header = new DataView(bytes.buffer);
      bytes.set(session, 1); header.setUint32(17, data.length, false); header.setUint16(21, chunkSize, false);
      header.setUint32(23, dataShardCount, false); header.setUint32(27, group, false);
      header.setUint8(31, k); header.setUint8(32, r); header.setUint8(33, shard); bytes.set(sha256, 34);
      header.setUint16(66, name.length, false); header.setUint16(68, mime.length, false); header.setUint16(70, chunkSize, false);
      bytes.set(name, 72); bytes.set(mime, 72 + name.length); bytes.set(payload, 72 + name.length + mime.length);
      header.setUint32(bytes.length - 4, crc32(bytes.subarray(0, -4)), false);
      return 'QRS2:' + base64Url(bytes);
    }
    function groupDataShardCount(group) {
      if (!Number.isInteger(group) || group < 0 || group >= groupCount) throw new RangeError('Indice de grup invalid.');
      return Math.min(16, dataShardCount - group * 16);
    }
    return Object.freeze({fileName, mimeType, chunkSize, frameCount, dataShardCount, parityShardCount, groupCount,
      byteCount: data.length, sha256Hex: Array.from(sha256, b => b.toString(16).padStart(2, '0')).join(''),
      dataShardsPerGroup: DATA_SHARDS_PER_GROUP, parityShardsPerFullGroup: PARITY_SHARDS_PER_FULL_GROUP,
      interleaveGroups: INTERLEAVE_GROUPS, frameAt,
      frameGroupIndex: index => address(index, dataShardCount).group,
      frameShardIndex: index => address(index, dataShardCount).shard,
      groupDataShardCount, groupParityShardCount: group => Math.ceil(groupDataShardCount(group) / 2)});
  }
  return Object.freeze({MAX_FILE_SIZE, DEFAULT_CHUNK_SIZE, DATA_SHARDS_PER_GROUP,
    PARITY_SHARDS_PER_FULL_GROUP, INTERLEAVE_GROUPS, MAX_CACHED_PARITY_GROUPS, createSender, crc32});
});
