'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const protocol = require('../protocol-v2.js');
const decode = frame => Buffer.from(frame.slice(5), 'base64url');
const payload = frame => { const bytes = decode(frame); const start = 72 + bytes.readUInt16BE(66) + bytes.readUInt16BE(68); return bytes.subarray(start, -4); };

test('QRS2 GF256 parity matches an independently hand-calculated K2 vector', async () => {
  const data = new Uint8Array(512);
  data[0] = 1; data[256] = 2; data[1] = 255; data[258] = 255;
  const sender = await protocol.createSender(data, 'vector.bin', 'application/octet-stream', 256);
  assert.equal(sender.dataShardCount, 2); assert.equal(sender.parityShardCount, 1);
  assert.deepEqual(Array.from(payload(sender.frameAt(2)).subarray(0, 3)), [7, 28, 227]);
});
test('QRS2 metadata, fixed payload lengths, SHA256, CRC32 and zero padding agree', async () => {
  const data = Uint8Array.from({length: 17003}, (_, index) => index % 256);
  const sender = await protocol.createSender(data, 'Știință-日本語-😀.bin', 'application/octet-stream', 512);
  assert.equal(sender.sha256Hex, createHash('sha256').update(data).digest('hex'));
  assert.equal(protocol.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  let session;
  const restored = Buffer.alloc(data.length);
  for (let frameIndex = 0; frameIndex < sender.frameCount; frameIndex++) {
    const frame = sender.frameAt(frameIndex), bytes = decode(frame);
    assert.match(frame, /^QRS2:[A-Za-z0-9_-]+$/);
    assert.equal(bytes[0], 0); assert.equal(bytes.readUInt32BE(17), data.length);
    assert.equal(bytes.readUInt16BE(21), 512); assert.equal(bytes.readUInt32BE(23), sender.dataShardCount);
    const group = bytes.readUInt32BE(27), k = bytes[31], r = bytes[32], shard = bytes[33];
    assert.equal(group, sender.frameGroupIndex(frameIndex)); assert.equal(shard, sender.frameShardIndex(frameIndex));
    assert.equal(k, sender.groupDataShardCount(group)); assert.equal(r, sender.groupParityShardCount(group));
    assert.equal(bytes.subarray(34, 66).toString('hex'), sender.sha256Hex);
    const nameLength = bytes.readUInt16BE(66), mimeLength = bytes.readUInt16BE(68);
    assert.equal(bytes.subarray(72, 72 + nameLength).toString('utf8'), sender.fileName);
    assert.equal(bytes.subarray(72 + nameLength, 72 + nameLength + mimeLength).toString('ascii'), sender.mimeType);
    assert.equal(bytes.readUInt16BE(70), 512);
    assert.equal(bytes.length, 72 + nameLength + mimeLength + 512 + 4);
    assert.equal(bytes.readUInt32BE(bytes.length - 4), protocol.crc32(bytes.subarray(0, -4)));
    if (session) assert.deepEqual(bytes.subarray(1, 17), session);
    session = bytes.subarray(1, 17);
    if (shard < k) {
      const offset = (group * 16 + shard) * 512, part = payload(frame);
      part.copy(restored, offset, 0, Math.min(512, data.length - offset));
      for (let i = Math.min(512, data.length - offset); i < 512; i++) assert.equal(part[i], 0);
    }
  }
  assert.deepEqual(restored, Buffer.from(data));
});
test('interleaving covers full and partial windows exactly once', async () => {
  for (const dataCount of [1, 2, 15, 16, 17, 48, 63, 64, 65, 69, 127, 128, 129]) {
    const sender = await protocol.createSender(new Uint8Array(dataCount * 256), 'a', 'text/plain', 256);
    const seen = new Set();
    for (let i = 0; i < sender.frameCount; i++) {
      const key = `${sender.frameGroupIndex(i)}:${sender.frameShardIndex(i)}`;
      assert.ok(!seen.has(key)); seen.add(key);
    }
    for (let group = 0; group < sender.groupCount; group++) {
      for (let shard = 0; shard < sender.groupDataShardCount(group) + sender.groupParityShardCount(group); shard++) {
        assert.ok(seen.has(`${group}:${shard}`));
      }
    }
  }
});
test('empty files have a recoverable all-zero parity shard and immutable sender data', async () => {
  const empty = await protocol.createSender(new Uint8Array(0), 'gol.bin', 'application/octet-stream');
  assert.equal(empty.frameCount, 2); assert.equal(empty.dataShardCount, 1); assert.equal(empty.parityShardCount, 1);
  assert.ok(payload(empty.frameAt(1)).every(value => value === 0));
  assert.equal(empty.sha256Hex, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  const bytes = new Uint8Array([1, 2, 3]);
  const sender = await protocol.createSender(bytes, 'a', 'text/plain');
  bytes[0] = 77; assert.equal(payload(sender.frameAt(0))[0], 1);
  assert.equal(sender.frameAt(1), sender.frameAt(1));
});
test('limits reject invalid metadata and keep the maximum envelope bounded', async () => {
  const bytes = new Uint8Array(0);
  for (const size of [0, 128, 640, 1025, '256']) await assert.rejects(protocol.createSender(bytes, 'a', 'text/plain', size));
  for (const name of ['', '..', '../a', 'a\\b', 'a\n', '\ud800', 'ș'.repeat(128)]) await assert.rejects(protocol.createSender(bytes, name, 'text/plain'));
  for (const mime of ['', 'a', '/a', 'a/b/c', 'text/plain; charset=UTF-8']) await assert.rejects(protocol.createSender(bytes, 'a', mime));
  await assert.rejects(protocol.createSender(new Uint8Array(protocol.MAX_FILE_SIZE + 1), 'a', 'text/plain'));
  const sender = await protocol.createSender(new Uint8Array(1024), 'a'.repeat(255), 'a/' + 'b'.repeat(125), 1024);
  assert.equal(sender.frameAt(0).length, 1981);
  assert.throws(() => sender.frameAt(-1), RangeError); assert.throws(() => sender.frameAt(sender.frameCount), RangeError);
  const another = await protocol.createSender(new Uint8Array(1024), 'a'.repeat(255), 'a/' + 'b'.repeat(125), 1024);
  assert.notDeepEqual(decode(sender.frameAt(0)).subarray(1, 17), decode(another.frameAt(0)).subarray(1, 17));
});
