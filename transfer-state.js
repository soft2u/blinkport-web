'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BlinkPortTransferState = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MAX_BYTES = 16 * 1024 * 1024;
  function settings(value) {
    if (!value || !['color4', 'color8', 'mono', 'legacy'].includes(value.mode)
        || ![256, 512, 1024].includes(value.density)) throw new Error('Choose a supported transfer setting.');
    return Object.freeze({mode: value.mode, density: value.density});
  }
  function payload(value) {
    if (!value || !(value.data instanceof Uint8Array)) throw new Error('The file could not be read. Please choose it again.');
    if (value.data.byteLength > MAX_BYTES) throw new Error('This file exceeds the 16 MiB limit.');
    return {data: new Uint8Array(value.data), fileName: value.fileName, mimeType: value.mimeType};
  }
  function createController({buildSender, onState = () => {}}) {
    let revision = 0, source = null, buildTail = Promise.resolve();
    let state = Object.freeze({phase: 'empty', revision, sender: null,
      settings: settings({mode: 'color4', density: 256}), error: null, reason: 'initial'});
    const emit = patch => { state = Object.freeze({...state, ...patch}); onState(state); };
    async function rebuild(config, reason) {
      const chosen = settings(config), current = ++revision, selected = source;
      emit({phase: selected ? 'building' : 'empty', revision: current, sender: null,
        settings: chosen, error: null, reason});
      if (!selected) return false;
      try {
        const input = await selected;
        if (current !== revision) return false;
        // One encoding job at a time; queued stale settings never encode or publish.
        const job = buildTail.then(async () => {
          if (current !== revision) return false;
          const sender = await buildSender(input, chosen);
          if (current !== revision) return false;
          emit({phase: 'ready', sender, error: null});
          return true;
        });
        buildTail = job.catch(() => {});
        return await job;
      } catch (error) {
        if (current === revision) emit({phase: 'error', sender: null,
          error: error instanceof Error ? error.message : String(error)});
        return false;
      }
    }
    return {
      setSource(value, config) {
        source = Promise.resolve(value).then(payload);
        return rebuild(config, 'source');
      },
      configure(config) { return rebuild(config, 'settings'); },
      getState() { return state; },
      clear() {
        source = null; revision++;
        emit({phase: 'empty', revision, sender: null, error: null, reason: 'clear'});
      }
    };
  }
  return {createController, MAX_BYTES};
});
