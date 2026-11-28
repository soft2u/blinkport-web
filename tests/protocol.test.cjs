'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const protocol = require('../protocol.js');
const qrcode = require('../vendor/qrcode.js');

test('CRC32 matches the published ISO-HDLC check value', () => {
  assert.equal(protocol.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('binary payload, UTF-8 metadata, header fields and checksums are exact', async () => {
  const original = Uint8Array.from({length: 1557}, (_, i) => i % 256);
  const sender = await protocol.createSender(original, 'Știință-日本語-😀.bin', 'application/octet-stream', 640);
  original[0] = 99;
  assert.equal(sender.frameCount, 3);
  const actual = [];
  let session;
  for (let index = 0; index < sender.frameCount; index++) {
    const frame = sender.frameAt(index);
    assert.match(frame, /^QRS1:[A-Za-z0-9_-]+$/);
    const bytes = Buffer.from(frame.slice(5), 'base64url');
    assert.equal(bytes.readUInt8(0), 0);
    assert.equal(bytes.readUInt32BE(17), 1557);
    assert.equal(bytes.readUInt16BE(21), 640);
    assert.equal(bytes.readUInt32BE(23), 3);
    assert.equal(bytes.readUInt32BE(27), index);
    const nameLength = bytes.readUInt16BE(63);
    const mimeLength = bytes.readUInt16BE(65);
    const payloadLength = bytes.readUInt16BE(67);
    assert.equal(bytes.subarray(69, 69 + nameLength).toString('utf8'), sender.fileName);
    assert.equal(bytes.subarray(69 + nameLength, 69 + nameLength + mimeLength).toString('ascii'), sender.mimeType);
    const start = 69 + nameLength + mimeLength;
    actual.push(bytes.subarray(start, start + payloadLength));
    assert.equal(bytes.length, start + payloadLength + 4);
    assert.equal(bytes.readUInt32BE(bytes.length - 4), protocol.crc32(bytes.subarray(0, -4)));
    assert.equal(bytes.subarray(31, 63).toString('hex'), sender.sha256Hex);
    if (session) assert.deepEqual(bytes.subarray(1, 17), session);
    session = bytes.subarray(1, 17);
  }
  const expected = Buffer.from(Array.from({length: 1557}, (_, i) => i % 256));
  assert.deepEqual(Buffer.concat(actual), expected);
  assert.equal(sender.sha256Hex, createHash('sha256').update(expected).digest('hex'));
  assert.equal(sender.frameAt(1), sender.frameAt(1));
  assert.throws(() => sender.frameAt(-1), RangeError);
  assert.throws(() => sender.frameAt(3), RangeError);
});

test('empty files and maximum metadata fit QR medium error correction', async () => {
  for (const sender of [
    await protocol.createSender(new Uint8Array(0), 'gol.bin', 'application/octet-stream'),
    await protocol.createSender(new Uint8Array(1024), 'a'.repeat(255), 'a/' + 'b'.repeat(125), 1024)
  ]) {
    const qr = qrcode(0, 'M');
    qr.addData(sender.frameAt(0), 'Byte');
    qr.make();
    assert.ok(qr.getModuleCount() <= 177);
    assert.equal(sender.frameCount, 1);
  }
  const empty = await protocol.createSender(new Uint8Array(0), 'a', 'text/plain');
  assert.equal(empty.sha256Hex, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('bad sizes and metadata are rejected and fresh transfers use different sessions', async () => {
  const data = new Uint8Array(0);
  for (const name of ['', '.', '..', '../a', 'a\\b', 'a\n', '\ud800', 'ș'.repeat(128)]) {
    await assert.rejects(protocol.createSender(data, name, 'text/plain'));
  }
  for (const mime of ['', 'text', '/text', 'a/b/c', 'text/plăin', 'text/plain; charset=UTF-8']) {
    await assert.rejects(protocol.createSender(data, 'a', mime));
  }
  for (const size of [0, 127, 1025, 640.5]) {
    await assert.rejects(protocol.createSender(data, 'a', 'text/plain', size));
  }
  await assert.rejects(protocol.createSender(new Uint8Array(protocol.MAX_FILE_SIZE + 1), 'a', 'text/plain'));
  const first = await protocol.createSender(data, 'a', 'text/plain');
  const second = await protocol.createSender(data, 'a', 'text/plain');
  assert.notEqual(first.frameAt(0), second.frameAt(0));
});
