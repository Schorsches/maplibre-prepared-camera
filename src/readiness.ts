import type {Map as LibreMap} from 'maplibre-gl';

export class TransitionTimeout extends Error {
  constructor() {
    super('The renderer did not become ready within the preparation budget.');
    this.name = 'TimeoutError';
  }
}

// Subscribe before the action. MapLibre can finish a zero-duration move synchronously.
export function observe(
  signal: AbortSignal,
  deadline: number,
  subscribe: (done: () => void, fail: (error: unknown) => void) => () => void,
  start: () => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw new TransitionTimeout();
    let unsubscribe = () => {};
    const stop = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      unsubscribe();
    };
    const done = () => { stop(); resolve(); };
    const fail = (error: unknown) => { stop(); reject(error); };
    const aborted = () => fail(signal.reason);
    const timer = Number.isFinite(deadline)
      ? setTimeout(() => fail(new TransitionTimeout()), deadline - performance.now()) : undefined;
    signal.addEventListener('abort', aborted, {once: true});
    try {
      unsubscribe = subscribe(done, fail);
      start();
    } catch (error) {
      fail(error);
    }
  });
}

export function rendered(map: LibreMap, signal: AbortSignal, deadline: number,
  event: 'idle' | 'render', accept?: (map: LibreMap) => boolean): Promise<void> {
  return observe(signal, deadline, (done, fail) => {
    const check = () => {
      try {
        if (map.loaded() && map.areTilesLoaded() && (!accept || accept(map))) done();
      } catch (e) { fail(e); }
    };
    map.on(event, check);
    return () => { map.off(event, check); };
  }, () => map.triggerRepaint());
}

/**
 * Resolves once the style document is parsed. Unlike isStyleLoaded(), this does not wait for tiles,
 * so it also holds for a map that is moving or loading.
 */
export function styleParsed(map: LibreMap, signal: AbortSignal, deadline: number): Promise<void> {
  if (map.getStyle()) return Promise.resolve();
  return observe(signal, deadline, done => {
    map.on('style.load', done);
    return () => { map.off('style.load', done); };
  }, () => {});
}

export function styleReady(map: LibreMap, signal: AbortSignal, deadline: number): Promise<void> {
  if (map.isStyleLoaded()) return Promise.resolve();
  return observe(signal, deadline, done => {
    map.on('style.load', done);
    return () => { map.off('style.load', done); };
  }, () => map.triggerRepaint());
}
