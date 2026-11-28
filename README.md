# BlinkPort web sender

BlinkPort sends a chosen file from a screen to an Android camera using animated optical codes. Files are processed locally; the sender does not upload payloads. The public website is [soft2u.ro/qr](https://soft2u.ro/qr/).

This repository contains the **web sender only**. **Android source is not part of this repository.** The separately distributed Android preview can be downloaded from the website. No Google Play listing is currently linked.

## Run locally

Use Python 3 and a current browser with Web Crypto:

```sh
python serve.py --no-browser
```

Open `http://127.0.0.1:8765/`. The development server listens on loopback only; stop it with Ctrl+C. On Windows, `py -3` can replace `python`. Use `--port 8766` to choose another port. Omit `--no-browser` to open the page automatically.

The browser needs HTTPS or localhost for Web Crypto. All runtime libraries are included: no package installation, remote font, or runtime CDN is required. Loading the hosted page initially needs a connection. Once loaded, the sender works offline; reopening it offline is not guaranteed.

## Try a transfer

1. Open BlinkPort on an Android 8+ device and choose **Receive**.
2. Open the sender on another screen and select **Try a sample transfer**, or choose a file and select **Start transfer**.
3. Keep the entire code, its white quiet zone, and all calibration bands in view. Try full screen.
4. Wait for the receiver to confirm completion, pause the sender, and save the received file from Android.

Defaults are **4 colors, 256 bytes per layer (Robust), and 4 frames per second**. Start with a small file. The 16 MiB cap is a resource limit, not a promise of fast transmission.

The advanced settings offer 8 colors, resilient black-and-white, and legacy QRS1 compatibility. Mode or density changes rebuild the prepared file, create a new session, and pause transmission. Choose **New transfer** on the receiver before restarting. Only the newest pending settings or source can become active. Encoding jobs are serialized to bound concurrent working copies. Frame speed changes apply immediately without changing the transfer session.

Frames repeat and each cycle rotates its starting position. The counter describes display activity, not reception progress. This one-way sender receives no delivery confirmation. Putting the page in the background pauses transmission; it must be resumed manually.

## Data and protocol

- QRS1 compatibility and QRS2 envelopes are unchanged from QR Send.
- QRS2 uses systematic Reed–Solomon GF(256), groups of up to 16 data shards, and up to 8 recovery shards. It is bounded erasure coding, not a fountain code.
- Four colors carry two QRS2 frames per optical image; eight colors carry three.
- CRC32 checks each frame; SHA-256 checks the complete file.
- **There is no encryption or sender authentication.** Other cameras that can see the screen may receive the file.
- File names and MIME types are preserved when valid. Names are limited to 255 UTF-8 bytes; MIME types to 127 ASCII characters without parameters. Invalid metadata is rejected, not silently renamed.
- The web UI uses a strict Content Security Policy with `connect-src 'none'`; it has no upload path, analytics, or account system. Normal hosting/CDN access logs are described in [privacy.html](privacy.html).

The public wire format and carrier layout are documented in [docs/PROTOCOL-V2.md](docs/PROTOCOL-V2.md) and [docs/COLOR-CARRIER.md](docs/COLOR-CARRIER.md).

The preview Android APK uses a separate package from a future store release. The APK is distributed separately from this source tree and static web bundle.

## Checks

Use Node.js 20 or newer. These tests have no npm dependencies and do not need Android sources:

```sh
node --test tests/protocol.test.cjs tests/protocol-v2.test.cjs tests/transfer-state.test.cjs tests/app-state.test.cjs
node tests/color-qr.test.js
node --check app.js
```

The state tests cover pending reads, rapid mode/density changes, stale completion and failure, bounded encoder concurrency, immutable source data, limits, and configuration changes through the real wire encoders. The app tests exercise the actual UI event handlers in a small DOM harness; they do not replace visual browser checks.

## Build a static package

```sh
python package_static.py
```

This produces `dist/blinkport-web-0.9.zip` with an explicit allowlist of static files under `qr/`, and a matching preview at `dist/preview/qr/`. It excludes tests, helper scripts, private source, logs, and APKs. Upload the allowlisted contents under the existing site's `/qr/` route; provision `blinkport-0.9.apk` separately. Relative assets also support another subdirectory. HTTPS is required outside localhost.

The generated ZIP verifies its entry list and CRCs and reports its SHA-256. Do not deploy the whole working directory or publish a source archive by recursive copy.

## Project and license

Created by **Vasile Nechifor / Soft2U**. The work began in 2012, expanded into a master's dissertation in 2013, and restarted as BlinkPort in 2026. The website tells this story without distributing the academic documents.

Web sender code: **MIT**, copyright 2026 Vasile Nechifor / Soft2U; see [LICENSE](LICENSE).

The bundled `qrcode-generator` 1.4.4 retains its separate original MIT license and attribution in [vendor/LICENSE](vendor/LICENSE) and [vendor/PROVENANCE.txt](vendor/PROVENANCE.txt). No vendor license is replaced by the project license.

Support and privacy: [nechifor.vasile.nicusor@gmail.com](mailto:nechifor.vasile.nicusor@gmail.com).