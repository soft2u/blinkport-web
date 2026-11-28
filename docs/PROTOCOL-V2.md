# QRS2: systematic Reed-Solomon optical file transfer

QRS2 carries arbitrary file bytes independently of the visual carrier. Its text envelopes can be displayed as ordinary QR codes or supplied to a separate color carrier. QRS1 remains a separate wire version. This document specifies QRS2 completely; it does not claim compatibility with arbitrary other Reed-Solomon implementations using different generator matrices.

QRS2 is a finite, systematic **erasure code**, not a fountain or rateless code. For each group it generates K original data shards and R parity shards once. Any K distinct, correct shards of that group reconstruct its K data shards. Missing more than R shards in one group requires additional frames, for example on a later carousel pass. There is no acknowledgement channel or automatic sender-side completion confirmation.

## Limits and partitioning

- Original file size: 0 through 16,777,216 bytes inclusive (16 MiB).
- Shard/chunk size S: exactly 256, 512, 768, or 1,024 bytes. The codec API defaults to 512; the BlinkPort web UI explicitly selects 256 by default.
- Total data shards D: `max(1, ceil(fileSize / S))`.
- Groups: `ceil(D / 16)`, indexed from zero.
- Group g has `K = min(16, D - 16*g)` and `R = ceil(K / 2)`. Full groups therefore use K=16/R=8; the last partial group uses its smaller K and proportional R.
- Total parity shards: `ceil(D / 2)`. Total transmitted envelopes: D plus that parity count.
- A data shard with global index j contains bytes `[j*S, min((j+1)*S, fileSize))`, followed by zero padding to exactly S bytes. Every parity payload also has exactly S bytes.
- An empty file uses one all-zero data shard and one identical all-zero parity shard. Either reconstructs the empty file. Its digest is SHA-256 of zero bytes, not of the padded shard.

Data shards in a group have local indices `0 .. K-1`; parity shards have indices `K .. K+R-1`. The highest possible D is 65,536, group count 4,096, and frame count 98,304. Counts are derived and verified, never trusted as allocation sizes by themselves.

## Text and binary envelope

The ASCII text starts with `QRS2:` and continues with canonical RFC 4648 Base64URL (`A-Z a-z 0-9 - _`), without padding, whitespace, or line breaks. Noncanonical final padding bits are rejected. Maximum length is **1,981 ASCII characters**, representing at most 1,482 binary bytes. The minimum valid envelope has 453 text characters.

All multi-byte integers are unsigned big-endian. All size/count/index values must satisfy the limits above. Offsets below refer to decoded binary bytes and start at zero.

| Offset | Bytes | Field | Required value or interpretation |
| --- | ---: | --- | --- |
| 0 | 1 | Flags | Zero; unknown bits are rejected. |
| 1 | 16 | Session ID | Fresh cryptographically random bytes for each sender instance. |
| 17 | 4 | File size | Original unpadded byte count. |
| 21 | 2 | Chunk size S | One of 256/512/768/1024. |
| 23 | 4 | Total data shard count D | Exactly `max(1, ceil(fileSize/S))`. |
| 27 | 4 | Group index g | `0 <= g < ceil(D/16)`. |
| 31 | 1 | K | Exactly `min(16, D-16*g)`. |
| 32 | 1 | R | Exactly `ceil(K/2)`. |
| 33 | 1 | Shard index | Strictly less than K+R. |
| 34 | 32 | SHA-256 | Digest of the entire original file, excluding zero padding. |
| 66 | 2 | Name length | 1–255 UTF-8 bytes. |
| 68 | 2 | MIME length | 3–127 ASCII bytes. |
| 70 | 2 | Payload length | Exactly S. |
| 72 | name length | File name | Strict UTF-8, original spelling. |
| variable | MIME length | MIME type | Original ASCII `type/subtype`. |
| variable | S | Shard payload | Data or parity as described above. |
| final 4 | 4 | CRC32 | CRC-32/ISO-HDLC over all preceding decoded bytes, stored big-endian. |

CRC32 uses polynomial `0x04C11DB7` (reflected `0xEDB88320`), initial state `0xFFFFFFFF`, reflected input/output, and final XOR `0xFFFFFFFF`. ASCII `123456789` yields `0xCBF43926`. Trailing bytes are rejected.

Every envelope repeats the session ID, file size, S, D, digest, name, and MIME type. A receiver can begin with any data or parity shard; frame zero is not required. These invariant fields must agree throughout a session. Group-specific K/R are checked against D and g.

File names must not be empty, `.` or `..`, contain `/`, `\`, or ISO controls U+0000–U+001F/U+007F–U+009F. UTF-8 must be well formed; no replacement decoding or normalization is performed. Names are metadata, never trusted paths. MIME has exactly one slash with nonempty tokens on both sides. Token characters are ASCII letters, digits, and `!#$%&'*+.^_` plus backtick, `|`, `~`, `-`. Parameters and whitespace are not supported. A supplied data shard's final padding is checked immediately; recovered data padding is checked before committing reconstructed shards.

## Exact erasure-code construction

The JavaScript sender implementation is written for this project and does not include third-party Reed-Solomon code.

1. Work in GF(2^8) with reduction polynomial `x^8+x^4+x^3+x^2+1`, represented by `0x11d`. Field addition/subtraction is XOR. The multiplicative generator for exponent/log tables is the element `0x02`.
2. For a group with N=K+R, form an N×K Vandermonde matrix V. Row r, column c is the field element `r^c`, for integer labels r=0..N-1 and c=0..K-1. Define every `r^0` as 1, including `0^0`.
3. Let A be the first K rows of V. Compute `G = V * inverse(A)` over the field. The first K rows of G are the identity, so the original data shards are transmitted unchanged.
4. For parity local index p=0..R-1 and each byte offset b, calculate `parity[p][b] = XOR_i (G[K+p][i] * data[i][b])`.
5. To recover, choose any K distinct available shard indices, form B from the corresponding rows of G, and calculate `data[b] = inverse(B) * available[b]`. A receiver may choose the first K available indices in ascending order. Missing shards are null entries, never filled with synthetic zeros before decoding.

Distinct field labels give invertible K-row Vandermonde submatrices; multiplication by the invertible A inverse preserves that property. Thus the recovery condition is any K **correct** distinct shards. CRC32 discards ordinary damaged frames as erasures. This is not an unidentified-error correction algorithm: an intentionally modified shard with recomputed CRC can contaminate reconstruction, which is detected by padding checks or the final file digest.

A small independent check vector: K=2/R=1 produces parity coefficients `[3,2]`. Data byte pairs `(1,2)`, `(255,0)`, `(0,255)` produce parity bytes `7`, `28`, `227` respectively.

## Deterministic interleaving

Groups are divided into consecutive windows of four. Within a window, transmit local shard index 0 from each group, then index 1 from each group, and so on. Skip an index when the final partial group does not have that many shards. Finish all shards in a window before moving to the next window. The last window may contain fewer than four groups.

For four full groups, the first indices are `(g0,s0), (g1,s0), (g2,s0), (g3,s0), (g0,s1), …, (g3,s23)`. This spreads short adjacent frame losses across groups. It does not guarantee recovery from arbitrary bursts or periodic capture aliasing: losing every fourth displayed frame can erase a whole group's shards if the presentation order repeats unchanged. Presentation code may rotate the starting frame or otherwise schedule the same finite envelope set between carousel passes. Such scheduling changes neither the wire envelope nor the deterministic `frameAt(i)` ordering.

## Receiver interoperability requirements and memory

This repository contains a sender, not a receiver. The following requirements describe compatible receiver behavior; they do not promise a receiver API in this source tree.

All text, CRC, sizes, group parameters, lengths, name/MIME, and direct data padding are validated before file-sized allocation. A structurally valid first shard pins the session. A different valid session is classified as foreign without changing existing progress. Inconsistent metadata in the same session is invalid. Only an explicit receiver reset permits a new session.

Direct data shards are copied into one file buffer. Parity is retained only for incomplete groups. On reaching K distinct available shards, missing data is reconstructed, padding checked, and parity released. Duplicate payloads do not increase progress; conflicting repeated payloads are invalid. Late parity after a recovered group is checked by computing only that requested parity row from the recovered data.

Receiver progress counts recovered data shards against total data shards; parity alone does not increase this progress. Recovered byte counts include original file bytes already present or recovered, excluding zero padding and parity. These are provisional bytes until complete-file SHA-256 passes. File contents must not be made available as a completed transfer before that check; returned data should be copied defensively.

If recovered padding is invalid, only that group's collection/data/progress is cleared and the session remains pinned. If final SHA-256 is invalid, the complete collection is zeroed and group bookkeeping cleared, while session metadata remains pinned for a fresh carousel retry. No unbounded history of failed attempts is retained. A foreign session still requires explicit reset.

The sender retains its file copy and at most four groups of cached parity: at most 32 KiB at S=1024. Parity generation has temporary storage for at most 16 data shards. The receiver retains one file buffer of at most 16 MiB, group bookkeeping, and at most `ceil(D/2)*S` bytes of parity (no more than 8 MiB plus 1 KiB). Recovery scratch storage is bounded by one group of at most 24 available and 16 recovered shards. Shared multiplication tables use 65,536 byte entries; generator matrices are bounded by supported K/R pairs. Application-level preview, camera, and returned defensive copies are additional memory outside this transport's bound.

CRC32 and SHA-256 provide error detection, not sender authentication or encryption. Anyone who can construct a consistent session can supply their own digest. Do not present a valid file digest as proof of who sent the file.

## JavaScript API and reproducible checks

Browser global `QrSendProtocolV2` and CommonJS exports expose `createSender`, constants, and `crc32`. `await createSender(bytes, name, mime, chunkSize)` returns an immutable object with `frameAt`, `frameCount`, `fileName`, `mimeType`, `byteCount`, `sha256Hex`, `chunkSize`, `dataShardCount`, `parityShardCount`, `groupCount`, `dataShardsPerGroup`, `parityShardsPerFullGroup`, `interleaveGroups`, `frameGroupIndex`, `frameShardIndex`, `groupDataShardCount`, and `groupParityShardCount`. Production IDs use Web Crypto randomness; SHA-256 uses `crypto.subtle.digest`.

Run from the repository root with Node.js 20 or newer:

```sh
node --test tests/protocol-v2.test.cjs tests/transfer-state.test.cjs
```

The protocol tests check the independent K=2 parity vector, exact metadata/header fields, SHA-256, CRC32, zero padding, deterministic interleaving, empty files, immutable sender data, random sessions, and input/envelope limits. The state tests check reconfiguration and session replacement using the real encoders as well as controlled asynchronous races.

The public tests do not provide a receiver implementation or establish camera throughput. Physical camera performance and color-carrier behavior require separate measurement.
