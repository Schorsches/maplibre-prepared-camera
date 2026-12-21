import type {Map as LibreMap} from 'maplibre-gl';

/** Keys MapLibre's keyboard handler moves the camera with. */
const KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '+', '=', '-', '_']);
const POINTER_HANDLERS = ['dragPan', 'dragRotate', 'touchZoomRotate', 'touchPitch', 'doubleClickZoom', 'boxZoom'] as const;
const EVENTS = ['pointerdown', 'wheel', 'keydown'] as const;

/**
 * Whether MapLibre would answer this input by moving the camera. A page scrolling over a map with scrollZoom off,
 * a Shift press or a tap on a map with interactive: false never stops a native flight, so it must not stop ours.
 */
export function movesCamera(map: LibreMap, event: Event): boolean {
  const cooperative = map.cooperativeGestures?.isEnabled() ?? false;
  if (event.type === 'wheel') {
    const {ctrlKey, metaKey} = event as WheelEvent;
    return (map.scrollZoom?.isEnabled() ?? false) && (!cooperative || ctrlKey || metaKey);
  }
  if (event.type === 'keydown') {
    const {key, altKey, ctrlKey, metaKey} = event as KeyboardEvent;
    return (map.keyboard?.isEnabled() ?? false) && !altKey && !ctrlKey && !metaKey && KEYS.has(key);
  }
  // With cooperative gestures one finger scrolls the page; the map answers from the second finger on.
  const {pointerType, isPrimary} = event as PointerEvent;
  if (cooperative && pointerType === 'touch' && isPrimary) return false;
  return POINTER_HANDLERS.some(name => map[name]?.isEnabled() ?? false);
}

/** Calls back on input that would move the camera, before MapLibre's own handlers see it. Controls don't count. */
export function onGesture(map: LibreMap, callback: () => void): () => void {
  const container = map.getContainer(), surface = map.getCanvasContainer();
  const listener = (event: Event) => { if (surface.contains(event.target as Node | null) && movesCamera(map, event)) callback(); };
  for (const type of EVENTS) container.addEventListener(type, listener, {capture: true, passive: true});
  return () => { for (const type of EVENTS) container.removeEventListener(type, listener, true); };
}
