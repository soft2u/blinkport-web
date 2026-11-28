(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QrSendProtocol = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_FILE_SIZE = 16 * 1024 * 1024;
  const DEFAULT_CHUNK_SIZE = 640;
  const encoder = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    crcTable[n] = value >>> 0;
  }
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const value of bytes) crc = crcTable[(crc ^ value) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }
  function fileNameBytes(name) {
    if (typeof name !== 'string' || !name || name === '.' || name === '..'
        || name.length > 255 || /[\/\\\u0000-\u001f\u007f-\u009f]/.test(name)) {
      throw new Error('Numele fișierului este invalid. Folosește un nume fără căi sau caractere de control.');
    }
    // TextEncoder replaces isolated surrogates; the wire protocol requires strict Unicode.
    for (let i = 0; i < name.length; i++) {
      const value = name.charCodeAt(i);
      if (value >= 0xd800 && value <= 0xdbff) {
        const next = name.charCodeAt(++i);
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('Numele conține Unicode invalid.');
      } else if (value >= 0xdc00 && value <= 0xdfff) throw new Error('Numele conține Unicode invalid.');
    }
    const bytes = encoder.encode(name);
    if (bytes.length > 255) throw new Error('Numele depășește 255 octeți UTF-8. Redenumește fișierul pentru transfer.');
    return bytes;
  }
  function mimeTypeBytes(mime) {
    if (typeof mime !== 'string' || mime.length > 127
        || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+\/[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(mime)) {
      throw new Error('Tipul MIME trebuie să fie de forma tip/subtip, fără parametri.');
    }
    return encoder.encode(mime);
  }
  function base64Url(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function hex(bytes) {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function createSender(input, fileName, mimeType, chunkSize = DEFAULT_CHUNK_SIZE) {
    if (!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) {
      throw new TypeError('Datele trebuie să fie Uint8Array sau ArrayBuffer.');
    }
    if (input.byteLength > MAX_FILE_SIZE) throw new Error('Fișierul depășește limita de 16 MiB.');
    if (!Number.isInteger(chunkSize) || chunkSize < 128 || chunkSize > 1024) {
      throw new Error('Dimensiunea fragmentului trebuie să fie între 128 și 1024 octeți.');
    }
    const name = fileNameBytes(fileName);
    const mime = mimeTypeBytes(mimeType);
    if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
      throw new Error('Verificarea fișierului necesită Web Crypto. Deschide pagina prin HTTPS (https://soft2u.ro/qr/) sau prin localhost, într-un browser actual.');
    }
    const data = new Uint8Array(input instanceof ArrayBuffer ? new Uint8Array(input) : input);
    const sha256 = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data));
    const session = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const frameCount = Math.max(1, Math.ceil(data.length / chunkSize));
    function frameAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= frameCount) throw new RangeError('Indice de cadru invalid.');
      const offset = index * chunkSize;
      const payloadLength = Math.min(chunkSize, data.length - offset);
      const bytes = new Uint8Array(69 + name.length + mime.length + payloadLength + 4);
      const header = new DataView(bytes.buffer);
      bytes.set(session, 1);
      header.setUint32(17, data.length, false);
      header.setUint16(21, chunkSize, false);
      header.setUint32(23, frameCount, false);
      header.setUint32(27, index, false);
      bytes.set(sha256, 31);
      header.setUint16(63, name.length, false);
      header.setUint16(65, mime.length, false);
      header.setUint16(67, payloadLength, false);
      bytes.set(name, 69);
      bytes.set(mime, 69 + name.length);
      bytes.set(data.subarray(offset, offset + payloadLength), 69 + name.length + mime.length);
      header.setUint32(bytes.length - 4, crc32(bytes.subarray(0, bytes.length - 4)), false);
      return 'QRS1:' + base64Url(bytes);
    }
    return Object.freeze({fileName, mimeType, chunkSize, frameCount, byteCount: data.length,
      sha256Hex: hex(sha256), frameAt});
  }
  return Object.freeze({MAX_FILE_SIZE, DEFAULT_CHUNK_SIZE, createSender, crc32});
});
