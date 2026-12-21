import type {Map as LibreMap} from 'maplibre-gl';
import {observe} from './readiness.js';

const SNAPSHOT = 'prepared-camera-snapshot';

/**
 * A 2D copy of what the user sees of the map right now. Call it inside a completed render or right after
 * map.redraw(), while the WebGL drawing buffer is still valid. When a snapshot already covers the map, that is
 * what the user sees, so it is copied instead of the canvas underneath.
 */
function copyView(live: LibreMap) {
  const canvas = live.getCanvas(), doc = canvas.ownerDocument;
  const source = [...live.getContainer().querySelectorAll<HTMLCanvasElement>('canvas.' + SNAPSHOT)].at(-1) ?? canvas;
  const snapshot = doc.createElement('canvas');
  snapshot.className = SNAPSHOT;
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.width = source.width; snapshot.height = source.height;
  snapshot.getContext('2d')!.drawImage(source, 0, 0);
  return snapshot;
}

/** Runs copyView inside the next completed render. */
async function copyNextRender(live: LibreMap, signal: AbortSignal, deadline: number) {
  let snapshot: HTMLCanvasElement | undefined;
  await observe(signal, deadline, (done, fail) => {
    const copy = () => { try { snapshot = copyView(live); done(); } catch (error) { fail(error); } };
    live.once('render', copy);
    return () => { live.off('render', copy); };
  }, () => live.triggerRepaint());
  return snapshot!;
}

/**
 * Fly: freezes only the map picture. The snapshot sits directly above the WebGL canvas, below markers and popups,
 * which stay in place because the warm-up's moves are silent. It lets input through.
 */
export async function freeze(live: LibreMap, signal: AbortSignal, deadline: number) {
  const snapshot = await copyNextRender(live, signal, deadline), canvas = live.getCanvas();
  snapshot.style.cssText = `position:absolute;left:0;top:0;width:${canvas.clientWidth}px;height:${canvas.clientHeight}px;pointer-events:none`;
  canvas.after(snapshot);
  return snapshot;
}

/** A static copy of a marker or popup. cloneNode leaves canvases empty, and some markers are drawn on one. */
function cloneOverlay(element: Element) {
  const clone = element.cloneNode(true) as Element;
  const from = element.matches('canvas') ? [element] : [...element.querySelectorAll('canvas')];
  const to = clone.matches('canvas') ? [clone] : [...clone.querySelectorAll('canvas')];
  from.forEach((canvas, i) => {
    try { (to[i] as HTMLCanvasElement).getContext('2d')?.drawImage(canvas as HTMLCanvasElement, 0, 0); } catch { /* an empty canvas has nothing to copy */ }
  });
  // A copied radio button would join the original's group and uncheck it.
  for (const radio of clone.querySelectorAll('input[type=radio]')) radio.removeAttribute('name');
  return clone;
}

export interface Curtain { readonly element: HTMLElement; remove(): void }

const popupsOf = (container: HTMLElement) => container.querySelectorAll<HTMLElement>(':scope > .maplibregl-popup');
/** Per container with a curtain: how many are up, and how to undo what keeps the live overlays below them. */
const curtained = new WeakMap<HTMLElement, {count: number; undo: () => void}>();

/** Whatever z-index an app gives its markers and popups, the live ones must not show through a curtain. */
function coverOverlays(live: LibreMap) {
  const container = live.getContainer(), surface = live.getCanvasContainer();
  let state = curtained.get(container);
  if (!state) {
    const isolation = surface.style.isolation, popups = [...popupsOf(container)].map(popup => [popup, popup.style.visibility] as const);
    surface.style.isolation = 'isolate';
    for (const [popup] of popups) popup.style.visibility = 'hidden';
    curtained.set(container, state = {count: 0, undo: () => {
      surface.style.isolation = isolation;
      for (const [popup, visibility] of popups) popup.style.visibility = visibility;
    }});
  }
  state.count++;
  const held = state;
  return () => { if (--held.count === 0) { curtained.delete(container); held.undo(); } };
}

/**
 * Jump: freezes the map picture together with static copies of its markers and popups, because the live ones
 * follow the camera to the destination at once. Sits above all of them and below the controls.
 */
function curtain(live: LibreMap, snapshot: HTMLCanvasElement, interactive: boolean): Curtain {
  const container = live.getContainer(), surface = live.getCanvasContainer(), doc = container.ownerDocument;
  const element = doc.createElement('div'), overlays = doc.createElement('div');
  element.className = 'prepared-camera-curtain';
  element.setAttribute('aria-hidden', 'true');
  element.style.cssText = 'position:absolute;inset:0;overflow:hidden;z-index:1;pointer-events:' + (interactive ? 'auto' : 'none');
  snapshot.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  overlays.inert = true;
  // A curtain that is already up shows the overlays the user sees; the live ones have moved on underneath.
  const previous = [...container.querySelectorAll(':scope > .prepared-camera-curtain > div')].at(-1);
  const shown = previous ? [...previous.children]
    : [...[...surface.children].filter(child => child !== live.getCanvas() && !child.classList.contains(SNAPSHOT)), ...popupsOf(container)];
  overlays.append(...shown.map(cloneOverlay));
  element.append(snapshot, overlays);
  const uncover = coverOverlays(live);
  container.append(element);
  let up = true;
  return {element, remove() { if (up) { up = false; element.remove(); uncover(); } }};
}

/** jumpToPC: puts the curtain up after the next render. It catches input, so the hidden map can't be moved. */
export async function putCurtain(live: LibreMap, signal: AbortSignal, deadline: number) {
  return curtain(live, await copyNextRender(live, signal, deadline), true);
}

/**
 * map.jumpTo: the same in this very call. redraw() renders synchronously, so the picture can be copied at once.
 * An app that waits for the next render or idle means the one after its jump, so this frame's are not announced.
 */
export function putCurtainNow(live: LibreMap) {
  const own = Object.getOwnPropertyDescriptor(live, 'fire'), fire = live.fire;
  Object.defineProperty(live, 'fire', {configurable: true, writable: true, value(this: LibreMap, event: unknown, ...rest: unknown[]) {
    const type = typeof event === 'string' ? event : (event as {type?: string})?.type;
    return type === 'render' || type === 'idle' ? this : (fire as (...args: unknown[]) => LibreMap).call(this, event, ...rest);
  }});
  try { live.redraw(); }
  finally { if (own) Object.defineProperty(live, 'fire', own); else delete (live as unknown as Record<string, unknown>).fire; }
  return curtain(live, copyView(live), false);
}
