'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const modeNames = {color4: '4 colors', color8: '8 colors', mono: 'Black & white', legacy: 'Legacy QR Send 0.1'};
  const densityNames = {256: 'Robust', 512: 'Balanced', 1024: 'Dense'};
  const panel = document.querySelector('.transmission');
  const stage = document.querySelector('.qr-stage');
  const qrCache = new Map();
  let sender = null, index = 0, position = 0, cycle = 1, cachedBytes = 0;
  let playing = false, timer = null, wakeLock = null, wakeLockPending = false;
  let expanded = false, hadNativeFullscreen = false, layoutError = false, hasPreparedSession = false;
  const secure = window.isSecureContext && !!window.crypto?.subtle;
  const config = () => ({mode: $('mode').value, density: Number($('density').value)});
  const formatBytes = bytes => bytes < 1024 ? `${bytes} B`
    : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(2)} MiB`;
  const message = text => { $('message').textContent = text; };
  function preparationError(error) {
    const detail = error?.message || String(error);
    if (/MIME/.test(detail)) return 'The file type is not supported in this format. Use a MIME type without parameters.';
    if (/255/.test(detail)) return 'The file name exceeds 255 UTF-8 bytes. Rename the file and try again.';
    if (/Unicode/.test(detail)) return 'The file name contains invalid Unicode. Rename the file and try again.';
    if (/Nume|Numele/.test(detail)) return 'The file name contains unsupported characters. Rename the file and try again.';
    if (/16 MiB/.test(detail)) return 'This file exceeds the 16 MiB limit. Choose a smaller file.';
    if (/Web Crypto/.test(detail)) return 'Sending needs HTTPS and Web Crypto in a current browser.';
    return 'Could not prepare this transfer. Please choose the file again.';
  }
  function updateSummary() {
    const selected = config();
    $('config-summary').textContent = `${modeNames[selected.mode]} · ${densityNames[selected.density]} · ${$('fps').value} fps`;
    $('fps-value').textContent = `${$('fps').value} ${$('fps').value === '1' ? 'frame' : 'frames'} / second`;
  }
  function releaseWakeLock() {
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }
  async function requestWakeLock() {
    if (!navigator.wakeLock || wakeLock || wakeLockPending || document.hidden) return;
    wakeLockPending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (playing && !document.hidden) {
        wakeLock = lock;
        lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      } else lock.release().catch(() => {});
    } catch (_) { /* Best effort: the user can keep the display awake manually. */ }
    finally { wakeLockPending = false; }
  }
  function pause(status = 'Paused. The current frame stays visible.') {
    playing = false;
    clearTimeout(timer);
    timer = null;
    releaseWakeLock();
    $('toggle').textContent = 'Resume transfer';
    $('play-status').textContent = status;
    $('sender-state').textContent = sender ? 'Paused' : 'Ready when you are';
    $('sender-state').classList.remove('is-playing');
  }
  function fitExpandedQr() {
    if (!expanded) return;
    const height = window.visualViewport?.height || window.innerHeight;
    const width = Math.min(window.visualViewport?.width || window.innerWidth, panel.clientWidth);
    panel.style.setProperty('--visible-height', `${height}px`);
    const styles = getComputedStyle(panel);
    const horizontalPadding = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
    const verticalPadding = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom);
    // Keep the name, counter and controls outside the complete optical image.
    const side = Math.max(64, Math.floor(Math.min(width - horizontalPadding, height - verticalPadding - 170)));
    panel.style.setProperty('--qr-screen-size', `${side}px`);
  }
  function refreshQrLayout() {
    fitExpandedQr();
    if (!sender) return;
    try {
      drawFrame();
      if (layoutError) { message(''); layoutError = false; }
      $('toggle').disabled = false;
    } catch (_) {
      layoutError = true;
      pause();
      message('The code needs more room. Use full screen, Robust density, or a larger display.');
    }
  }
  function setExpanded(value) {
    expanded = value;
    panel.classList.toggle('is-expanded', value);
    document.body.classList.toggle('qr-expanded', value);
    $('fullscreen').textContent = value ? 'Exit full screen' : 'Full screen';
    $('fullscreen').setAttribute('aria-pressed', String(value));
    requestAnimationFrame(refreshQrLayout);
  }
  async function toggleFullscreen() {
    if (expanded) {
      if (document.fullscreenElement === panel && document.exitFullscreen) {
        try { await document.exitFullscreen(); } catch (_) { }
      }
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (panel.requestFullscreen) {
      try { await panel.requestFullscreen(); }
      catch (_) { /* CSS fallback also supports mobile Safari. */ }
    }
  }
  function drawFrame() {
    if (!sender) return;
    const canvas = $('qr');
    const ratio = window.devicePixelRatio || 1;
    const available = Math.max(1, stage.clientWidth);
    if (sender.planes > 1) {
      const pixels = Math.min(2048, Math.floor(available * ratio));
      const key = `${index}:${pixels}`;
      let cached = qrCache.get(key);
      if (!cached) {
        const frames = Array.from({length: sender.planes}, (_, p) =>
          sender.raw.frameAt((index * sender.planes + p) % sender.raw.frameCount));
        const encoded = ColorQr.encode(frames, pixels);
        const image = new ImageData(pixels, pixels);
        for (let i = 0; i < encoded.pixels.length; i++) {
          const color = encoded.pixels[i];
          image.data[i * 4] = (color >>> 16) & 255;
          image.data[i * 4 + 1] = (color >>> 8) & 255;
          image.data[i * 4 + 2] = color & 255;
          image.data[i * 4 + 3] = 255;
        }
        cached = {image, scale: encoded.scale};
        qrCache.set(key, cached);
        cachedBytes += image.data.byteLength;
        while (cachedBytes > 24 * 1024 * 1024 || qrCache.size > 4) {
          const oldest = qrCache.keys().next().value;
          cachedBytes -= qrCache.get(oldest).image.data.byteLength;
          qrCache.delete(oldest);
        }
      }
      canvas.width = pixels;
      canvas.height = pixels;
      canvas.style.width = `${pixels / ratio}px`;
      canvas.getContext('2d', {alpha: false}).putImageData(cached.image, 0, 0);
      $('optical-note').textContent = cached.scale < 4
        ? 'Small color cells: try full screen, Robust density, or black & white mode.' : '';
    } else {
      $('optical-note').textContent = '';
      let matrix = qrCache.get(index);
      if (!matrix) {
        matrix = qrcode(0, 'M');
        matrix.addData(sender.raw.frameAt(index), 'Byte');
        matrix.make();
        qrCache.set(index, matrix);
        if (qrCache.size > 24) qrCache.delete(qrCache.keys().next().value);
      }
      const modules = matrix.getModuleCount();
      const total = modules + 8;
      // Integer device-pixel scale with an intact four-module white quiet zone.
      const scale = Math.floor(available * ratio / total);
      if (scale < 1) throw new Error('There is not enough room for this code.');
      const pixels = total * scale;
      canvas.width = pixels;
      canvas.height = pixels;
      canvas.style.width = `${pixels / ratio}px`;
      const context = canvas.getContext('2d', {alpha: false});
      context.imageSmoothingEnabled = false;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, pixels, pixels);
      context.fillStyle = '#000';
      for (let row = 0; row < modules; row++) {
        for (let column = 0; column < modules; column++) {
          if (matrix.isDark(row, column)) context.fillRect((column + 4) * scale, (row + 4) * scale, scale, scale);
        }
      }
    }
    $('frame-status').textContent = `Frame ${index + 1} of ${sender.frameCount} · Cycle ${cycle}`;
  }
  function schedule(renderMilliseconds = 0) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!playing || !sender) return;
      position++;
      if (position === sender.frameCount) { position = 0; cycle++; }
      index = (position + cycle - 1) % sender.frameCount;
      try {
        const start = performance.now();
        drawFrame();
        schedule(performance.now() - start);
      } catch (error) {
        pause();
        message(`The code could not be displayed: ${error.message || error}`);
      }
    }, Math.max(0, 1000 / Number($('fps').value) - renderMilliseconds));
  }
  function start() {
    if (!sender || document.hidden) return;
    try { drawFrame(); } catch (error) { pause(); message(error.message || String(error)); return; }
    playing = true;
    layoutError = false;
    message('');
    $('toggle').textContent = 'Pause transfer';
    $('sender-state').textContent = 'Transmitting';
    $('sender-state').classList.add('is-playing');
    $('play-status').textContent = 'Sending on repeat. Your receiver confirms when the file is complete.';
    requestWakeLock();
    schedule();
  }
  function showState(state) {
    pause();
    sender = state.sender;
    qrCache.clear();
    cachedBytes = 0;
    layoutError = false;
    $('toggle').disabled = !sender;
    $('ready').hidden = !sender;
    $('empty').hidden = !!sender;
    updateSummary();
    if (state.phase === 'building') {
      if (expanded) toggleFullscreen();
      $('sender-state').textContent = 'Preparing';
      $('empty-title').textContent = 'Preparing your transfer…';
      $('empty-description').textContent = 'Reading locally, checking integrity, and building the frames.';
      message('');
      if (hasPreparedSession) {
        $('session-notice').hidden = false;
        $('session-notice').textContent = state.reason === 'settings'
          ? 'Settings changed. This is a new transfer. Choose New transfer on the receiver, then start again.'
          : 'If the receiver is already receiving another file, choose New transfer.';
      }
    } else if (sender) {
      hasPreparedSession = true;
      index = 0; position = 0; cycle = 1;
      $('sender-state').textContent = 'Ready to send';
      $('file-name').textContent = sender.fileName;
      $('file-detail').textContent = `${formatBytes(sender.byteCount)} · ${sender.frameCount} ${sender.frameCount === 1 ? 'frame' : 'frames'} · ${modeNames[sender.settings.mode]} · ${densityNames[sender.settings.density]}`;
      $('toggle').textContent = 'Start transfer';
      $('play-status').textContent = 'Ready. Start when your receiver is in position.';
      message('');
      fitExpandedQr();
      try { drawFrame(); }
      catch (_) { layoutError = true; message('The code needs more room. Use full screen, Robust density, or a larger display.'); }
    } else {
      $('sender-state').textContent = state.phase === 'error' ? 'Could not prepare' : 'Ready when you are';
      $('empty-title').textContent = state.phase === 'error' ? 'Let’s try that again.' : 'Your file takes the spotlight.';
      $('empty-description').textContent = 'Choose a file or try the sample. Your transfer code will appear here.';
      message(state.error ? preparationError(state.error) : '');
    }
  }
  const controller = BlinkPortTransferState.createController({
    async buildSender(input, settings) {
      const protocol = settings.mode === 'legacy' ? QrSendProtocol : QrSendProtocolV2;
      const raw = await protocol.createSender(input.data, input.fileName, input.mimeType, settings.density);
      const planes = settings.mode === 'color4' ? 2 : settings.mode === 'color8' ? 3 : 1;
      return {...raw, raw, planes, settings, frameCount: Math.ceil(raw.frameCount / planes)};
    },
    onState: showState
  });
  $('file').addEventListener('change', () => {
    const file = $('file').files[0];
    if (!file || !secure) return;
    $('file').value = '';
    if (file.size > BlinkPortTransferState.MAX_BYTES) {
      controller.clear();
      message('This file exceeds the 16 MiB limit. Choose a smaller file.');
      return;
    }
    const source = file.arrayBuffer().then(buffer => ({
      data: new Uint8Array(buffer), fileName: file.name, mimeType: file.type || 'application/octet-stream'
    }));
    controller.setSource(source, config());
  });
  $('prepare-text').addEventListener('click', () => {
    if (!secure) return;
    controller.setSource({data: new TextEncoder().encode($('text').value), fileName: 'message.txt', mimeType: 'text/plain'}, config());
  });
  $('try-sample').addEventListener('click', async () => {
    if (!secure) return;
    const sample = 'Hello from BlinkPort!\n\nThis message travelled from a screen to a camera.\n'
      + 'No cable, no account, and no file upload.\n\n'
      + 'Built by Vasile Nechifor / Soft2U.\n'
      + 'Research began in 2012. A new chapter began in 2026.\n\n'
      + 'A small UTF-8 check: café · lumière · bună ziua · 你好 · 🌱\n';
    const prepared = await controller.setSource({
      data: new TextEncoder().encode(sample), fileName: 'blinkport-sample.txt', mimeType: 'text/plain'
    }, config());
    if (prepared) {
      start();
      if (window.matchMedia('(max-width: 760px)').matches) {
        panel.scrollIntoView({behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start'});
      }
    }
  });
  $('toggle').addEventListener('click', () => { if (playing) pause(); else start(); });
  for (const id of ['mode', 'density']) $(id).addEventListener('change', () => {
    updateSummary();
    if (secure) controller.configure(config());
  });
  $('fps').addEventListener('input', () => { updateSummary(); if (playing) schedule(); });
  $('fullscreen').addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement === panel) { hadNativeFullscreen = true; setExpanded(true); }
    else if (hadNativeFullscreen) { hadNativeFullscreen = false; setExpanded(false); }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && expanded && !document.fullscreenElement) setExpanded(false);
  });
  window.addEventListener('resize', refreshQrLayout);
  window.visualViewport?.addEventListener('resize', refreshQrLayout);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) pause('Paused while this tab is in the background. Resume when you are ready.');
  });
  window.addEventListener('pagehide', () => pause());
  updateSummary();
  if (!secure) {
    $('environment-warning').hidden = false;
    $('environment-warning').textContent = 'Sending needs HTTPS and Web Crypto. Open https://soft2u.ro/qr/ in a current browser, or use localhost for development. Files are not uploaded.';
    for (const id of ['file', 'prepare-text', 'try-sample']) $(id).disabled = true;
  }
})();
