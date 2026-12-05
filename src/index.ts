import type {FlyToOptions, JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {styleParsed, styleReady, TransitionTimeout} from './readiness.js';
import {copyCamera, easingFunction, readCamera, waitForView, type AcceptFrame} from './flight.js';
export type {AcceptFrame, View} from './flight.js';
import {Probe, type Pose} from './probe.js';
import {Coverage} from './coverage.js';
import {warmUp, WARMUP} from './warmup.js';
import {flyGated} from './gated.js';
export {TransitionTimeout};

export type CameraRequest =
  | {kind: 'jump'; camera: JumpToOptions}
  | {kind: 'fly'; camera: FlyToOptions};

export interface PreparedCameraOptions {
  /** Return a fresh MapLibre Map inside the supplied element. Configure both maps identically. */
  createMap: (container: HTMLElement, initialCamera?: JumpToOptions) => LibreMap;
  /** Deadline for destination readiness and handoff, in milliseconds. Default 5000. */
  maxWaitMs?: number;
  /** Maximum lifetime of an unplayed, already prepared transition. Default 10000. */
  holdMs?: number;
  /** Use render for continuously repainting maps; idle otherwise includes placement and fading. */
  readiness?: 'idle' | 'render';
  /** Optional content check at the current camera, evaluated at MapLibre idle. */
  acceptFrame?: AcceptFrame;
  /** Total time one flight may wait for coverage before it continues without it, in milliseconds. Default 2000. */
  maxHoldMs?: number;
}

export interface TransitionResult {
  /** instant: MapLibre would not animate this flyTo (reduced motion, animate false, maxDuration), so it ran natively. */
  mode: 'jump' | 'flight' | 'instant';
  /** Flight duration in milliseconds as MapLibre resolves it, for flights. */
  durationMs?: number;
  reason: 'requested' | 'instant';
  samplesReady: number;
  preparationMs: number;
  /** Flights: from the call that started the motion (flyTo or play) to the first camera move. */
  clickToMotionMs?: number;
  /** Flights: visible motion time divided by the requested duration. */
  stretch?: number;
  /** Flights: total time the flight waited for coverage. */
  heldMs?: number;
  /** Flights: frames that advanced without coverage after the maxHoldMs budget was spent. */
  forcedAdvances?: number;
}

const PLAY = Symbol('play');
type InternalTransition = PreparedTransition & {[PLAY]?: (calledAt: number) => Promise<TransitionResult>};

export interface PreparedTransition {
  readonly result: Readonly<TransitionResult>;
  play(): Promise<TransitionResult>;
  cancel(): void;
}

type Surface = {map: LibreMap; element: HTMLDivElement; coverage: Coverage};
type Job = {controller: AbortController; stage?: Surface; flying: boolean; clean: (() => void)[]};
const abortError = (reason: string) => new DOMException(reason, 'AbortError');
/**
 * The coverage gate counts tiles in MapLibre's out-of-view cache as placeholders. MapLibre draws them in
 * place of a loading tile from 6.21.0 on; earlier 6.x releases would show background where the gate saw coverage.
 */
function requireSupportedVersion(map: LibreMap) {
  const [major = 0, minor = 0] = String(map.version).split('.').map(Number);
  if (major !== 6 || minor < 21)
    throw new RangeError(`MapLibre Prepared Camera 0.3.0 needs MapLibre GL JS 6.21 or a later 6.x release; this map is ${map.version}.`);
}

const cameraChanged = (a: ReturnType<typeof readCamera>, b: ReturnType<typeof readCamera>) =>
  a.center.lng !== b.center.lng || a.center.lat !== b.center.lat || a.zoom !== b.zoom || a.bearing !== b.bearing ||
  a.pitch !== b.pitch || a.roll !== b.roll;

function numberOption(value: number, min: number, max: number, name: string) {
  if (!Number.isFinite(value) || value < min || value > max) throw new RangeError(name);
  return value;
}

function hide(surface: Surface, hidden: boolean) {
  surface.element.inert = hidden;
  surface.element.style.visibility = hidden ? 'hidden' : 'visible';
  surface.element.setAttribute('aria-hidden', String(hidden));
}

function remove(surface: Surface) {
  surface.coverage.release();
  try { surface.map.remove(); } finally { surface.element.remove(); }
}

/** Owns one visible renderer and creates one temporary renderer per transition. */
export class PreparedCamera extends EventTarget {
  readonly #root: HTMLDivElement;
  readonly #options: Required<Omit<PreparedCameraOptions, 'acceptFrame'>> & Pick<PreparedCameraOptions, 'acceptFrame'>;
  #front: Surface;
  #job?: Job;
  #disposed = false;
  #probe?: Probe;

  constructor(host: HTMLElement, options: PreparedCameraOptions) {
    super();
    const readiness = options.readiness ?? 'idle';
    if (!['idle','render'].includes(readiness)) throw new RangeError('readiness');
    for (const key of ['flightWaitMs', 'syncCameraDuringPlayback'])
      if (key in options) throw new TypeError(`${key} was removed in 0.3.0: Fly no longer records frames (see the README migration notes).`);
    this.#options = {...options, readiness,
      maxWaitMs: numberOption(options.maxWaitMs ?? 5000, 1, 120000, 'maxWaitMs'),
      holdMs: numberOption(options.holdMs ?? 10000, 1, 120000, 'holdMs'),
      maxHoldMs: numberOption(options.maxHoldMs ?? 2000, 0, 60000, 'maxHoldMs')};
    this.#root = host.ownerDocument.createElement('div');
    this.#root.style.cssText = 'position:relative;width:100%;height:100%;isolation:isolate';
    host.append(this.#root);
    let front: Surface | undefined;
    try {
      front = this.#surface(false);
      requireSupportedVersion(front.map);
    } catch (error) {
      if (front) remove(front);
      this.#root.remove();
      throw error;
    }
    this.#front = front;
  }

  get map(): LibreMap { return this.#front.map; }

  /** Bind application listeners or controls whenever the visible map is replaced. */
  onActiveChange(listener: (map: LibreMap, previous: LibreMap) => void): () => void {
    const changed = (event: Event) => {
      const {map, previous} = (event as CustomEvent<{map: LibreMap; previous: LibreMap}>).detail;
      listener(map, previous);
    };
    this.addEventListener('activechange', changed);
    return () => this.removeEventListener('activechange', changed);
  }

  #surface(hidden: boolean, initial?: JumpToOptions): Surface {
    const element = this.#root.ownerDocument.createElement('div');
    element.style.cssText = 'position:absolute;inset:0';
    if (hidden) { element.inert = true; element.style.visibility = 'hidden'; }
    this.#root.append(element);
    try {
      const map = this.#options.createMap(element, initial);
      const surface = {element, map, coverage: new Coverage(map)};
      hide(surface, hidden);
      return surface;
    } catch (error) { element.remove(); throw error; }
  }

  /** Cancel speculation, or stop an active flight at its current position. */
  cancel(): void { if (this.#job) this.#abort(this.#job, abortError('Transition cancelled')); }

  #abort(job: Job, reason: unknown) {
    if (this.#job !== job) return;
    this.#job = undefined;
    job.controller.abort(reason);
    for (const release of job.clean.splice(0)) release();
    if (job.flying) this.map.stop();
    if (job.stage) { remove(job.stage); job.stage = undefined; }
  }

  async jumpTo(camera: JumpToOptions, signal?: AbortSignal): Promise<TransitionResult> {
    return (await this.prepare({kind: 'jump', camera}, signal)).play();
  }

  async flyTo(camera: FlyToOptions, signal?: AbortSignal): Promise<TransitionResult> {
    const calledAt = performance.now();
    const prepared: InternalTransition = await this.prepare({kind: 'fly', camera}, signal);
    return prepared[PLAY] ? prepared[PLAY](calledAt) : prepared.play();
  }

  async prepare(input: CameraRequest, external?: AbortSignal): Promise<PreparedTransition> {
    if (this.#disposed) throw new Error('PreparedCamera has been destroyed');
    external?.throwIfAborted();
    const request: CameraRequest = input.kind === 'jump'
      ? {kind: 'jump', camera: copyCamera(input.camera)} : {kind: 'fly', camera: copyCamera(input.camera)};
    this.cancel();
    const originMap = this.map;
    const origin = readCamera(originMap);
    const job: Job = {controller: new AbortController(), flying: false, clean: []};
    this.#job = job;
    const signal = job.controller.signal;
    const cancel = () => this.#abort(job, abortError('The origin or user intent changed'));
    const externalAbort = () => this.#abort(job, external?.reason);
    external?.addEventListener('abort', externalAbort, {once: true});
    job.clean.push(() => external?.removeEventListener('abort', externalAbort));
    // Capture input before MapLibre starts its own gesture.
    for (const event of ['pointerdown', 'wheel', 'keydown']) {
      this.#root.addEventListener(event, cancel, {capture: true, passive: true});
      job.clean.push(() => this.#root.removeEventListener(event, cancel, true));
    }
    // A resize (a soft keyboard closing, say) fires move events but keeps the camera. The hidden Jump stage
    // fills the same box and resizes with it; a traced Fly is sized for the old viewport, so only Fly cancels.
    const moved = () => { if (cameraChanged(origin, readCamera(originMap))) cancel(); };
    const resized = () => { if (request.kind === 'fly') cancel(); };
    // The first style.load of a map created moments ago is not a style change.
    let styleLoaded = originMap.getStyle() !== undefined;
    const restyled = () => { if (styleLoaded) cancel(); styleLoaded = true; };
    const stopOriginWatch = () => {
      originMap.off('move', moved); originMap.off('resize', resized);
      originMap.off('style.load', restyled); originMap.off('webglcontextlost', cancel);
    };
    originMap.on('move', moved); originMap.on('resize', resized);
    originMap.on('style.load', restyled); originMap.on('webglcontextlost', cancel);
    job.clean.push(stopOriginWatch);
    const started = performance.now();
    const deadline = started + this.#options.maxWaitMs;
    try {
      if (request.kind === 'fly') {
        // The trace reads the live style's layers and sources.
        await styleParsed(originMap, signal, deadline);
        this.#probe ??= new Probe(this.#root, originMap);
        const flightDuration = await this.#probe.measure(originMap, request.camera, signal, deadline);
        signal.throwIfAborted();
        if (flightDuration === undefined) return this.#instant(job, request.camera, started, stopOriginWatch);
        const ease = easingFunction(originMap, request.camera);
        const poses = await this.#probe.trace(originMap, request.camera, flightDuration, ease, signal);
        signal.throwIfAborted();
        return this.#gatedFlight(job, request.camera, flightDuration, ease, poses, started, stopOriginWatch);
      }
      const initial = request.kind === 'jump' ? {...origin, ...request.camera} : origin;
      const stage = this.#surface(true, initial);
      job.stage = stage;
      const map = stage.map;
      // The factory can synchronously trigger application code that cancels this request.
      if (signal.aborted) { remove(stage); job.stage = undefined; signal.throwIfAborted(); }
      const onError = (e: {error: unknown}) => this.#abort(job, e.error);
      // MapLibre signals some 404s through sourcedata and can subsequently report idle.
      const failedTile = (event: unknown) => {
        if ((event as {tile?: {state?: string}}).tile?.state === 'errored')
          onError({error: new Error('A requested map tile is unavailable.')});
      };
      map.on('sourcedata',failedTile);
      map.on('error', onError);
      const contextLost = () => onError({error: new Error('The graphics context of the prepared map was lost.')});
      map.on('webglcontextlost', contextLost);
      job.clean.push(() => { map.off('sourcedata',failedTile); map.off('error', onError); map.off('webglcontextlost', contextLost); });
      await styleReady(map, signal, deadline);
      signal.throwIfAborted();
      map.jumpTo({...origin});
      map.jumpTo({...request.camera});
      const wait = (view: 'destination', end: number) =>
        waitForView(map, view, signal, end, this.#options);
      await wait('destination', deadline);
      signal.throwIfAborted();
      const result: TransitionResult = Object.freeze({mode: 'jump', reason: 'requested', samplesReady: 0,
        preparationMs: performance.now() - started});
      const expiry = setTimeout(cancel, this.#options.holdMs);
      job.clean.push(() => clearTimeout(expiry));
      let played: Promise<TransitionResult> | undefined;
      const play = async (): Promise<TransitionResult> => {
        signal.throwIfAborted();
        clearTimeout(expiry);
        // Recheck the rendered view on consumption (the prepared handle may have been held).
        await wait('destination', performance.now() + this.#options.maxWaitMs);
        signal.throwIfAborted();
        const focusWasOnMap = this.#front.element.contains(this.#root.ownerDocument.activeElement);
        const previous = this.#front;
        // Reveal is the commit point: settle the job first so nothing after it can cancel or revert the Jump.
        this.#front = stage;
        job.stage = undefined;
        this.#job = undefined;
        for (const release of job.clean.splice(0)) release();
        hide(stage, false);
        hide(previous, true);
        if (focusWasOnMap) map.getCanvas().focus({preventScroll: true});
        try { this.dispatchEvent(new CustomEvent('activechange', {detail: {map, previous: previous.map}})); }
        finally { remove(previous); }
        return result;
      };
      return {result, cancel, play: () => played ??= play().catch(error => { this.#abort(job, error); throw error; })};
    } catch (error) {
      this.#abort(job, error);
      throw error;
    }
  }

  /** A traced flight: warm coarse tiles behind a snapshot, then fly natively with the coverage gate. */
  #gatedFlight(job: Job, camera: FlyToOptions, duration: number, ease: (t: number) => number, poses: Pose[],
    started: number, stopOriginWatch: () => void): InternalTransition {
    const signal = job.controller.signal;
    const prepared: TransitionResult = Object.freeze({mode: 'flight', reason: 'requested', samplesReady: poses.length,
      preparationMs: performance.now() - started, durationMs: duration});
    const expiry = setTimeout(() => this.#abort(job, abortError('The prepared transition expired')), this.#options.holdMs);
    job.clean.push(() => clearTimeout(expiry));
    let played: Promise<TransitionResult> | undefined;
    const play = async (calledAt: number): Promise<TransitionResult> => {
      signal.throwIfAborted();
      clearTimeout(expiry);
      stopOriginWatch();
      const map = this.map, coverage = this.#front.coverage, tag = {};
      job.flying = true;
      // Any camera change that is not ours ends the flight where it is.
      const interrupted = (event: unknown) => {
        const source = (event as {preparedCamera?: unknown}).preparedCamera;
        if (source !== tag && source !== WARMUP) this.#abort(job, abortError('The camera was moved'));
      };
      const restyled = () => this.#abort(job, abortError('The style changed'));
      map.on('movestart', interrupted);
      map.on('style.load', restyled);
      job.clean.push(() => { map.off('movestart', interrupted); map.off('style.load', restyled); });
      await warmUp(map, coverage, poses, signal, performance.now() + this.#options.maxWaitMs);
      const flight = await flyGated(map, camera, duration, poses, coverage, ease, {maxHoldMs: this.#options.maxHoldMs, signal,
        eventData: {preparedCamera: tag},
        onProgress: k => this.dispatchEvent(new CustomEvent('flightprogress', {detail: {k}})),
        onHold: (heldMs, forced) => this.dispatchEvent(new CustomEvent('flighthold', {detail: {heldMs, forced}})),
        // Whoever ended our segment owns the camera now. A camera call made inside a MapLibre event listener
        // is already scheduled when our moveend arrives, so stopping here would cut it off.
        onTakenOver: () => { job.flying = false; this.#abort(job, abortError('The camera was moved')); },
        // Settle before the final moveend, so a transition chained from that event doesn't cancel this one.
        onFinish: () => {
          job.flying = false;
          if (this.#job === job) this.#job = undefined;
          for (const release of job.clean.splice(0)) release();
        }});
      job.flying = false;
      signal.throwIfAborted();
      this.#job = undefined;
      for (const release of job.clean.splice(0)) release();
      return Object.freeze({...prepared, clickToMotionMs: flight.firstMoveAt - calledAt,
        stretch: (flight.lastMoveAt - flight.firstMoveAt) / duration, heldMs: flight.heldMs, forcedAdvances: flight.forcedAdvances});
    };
    const run = (calledAt: number) => played ??= play(calledAt).catch(error => { this.#abort(job, error); throw error; });
    return {result: prepared, cancel: () => this.#abort(job, abortError('Transition cancelled')),
      play: () => run(performance.now()), [PLAY]: run};
  }

  /** MapLibre would not animate: run its own flyTo on the visible map, exactly as the caller asked. */
  #instant(job: Job, camera: FlyToOptions, started: number, stopOriginWatch: () => void): PreparedTransition {
    const result: TransitionResult = Object.freeze({mode: 'instant', reason: 'instant', samplesReady: 0,
      preparationMs: performance.now() - started});
    const expiry = setTimeout(() => this.#abort(job, abortError('The prepared transition expired')), this.#options.holdMs);
    job.clean.push(() => clearTimeout(expiry));
    let played: Promise<TransitionResult> | undefined;
    const play = async () => {
      job.controller.signal.throwIfAborted();
      stopOriginWatch();
      this.map.flyTo({...camera});
      this.#job = undefined;
      for (const release of job.clean.splice(0)) release();
      return result;
    };
    return {result, cancel: () => this.#abort(job, abortError('Transition cancelled')),
      play: () => played ??= play().catch(error => { this.#abort(job, error); throw error; })};
  }

  destroy(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.cancel();
    this.#probe?.remove();
    this.#probe = undefined;
    remove(this.#front);
    this.#root.remove();
  }
}
