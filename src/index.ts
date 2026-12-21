import type {FlyToOptions, JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {rendered, styleParsed, TransitionTimeout} from './readiness.js';
import {copyCamera, easingFunction, readCamera, waitForView, type AcceptFrame} from './flight.js';
export type {AcceptFrame, View} from './flight.js';
import {Probe, type Pose} from './probe.js';
import {Coverage} from './coverage.js';
import {warmUp, WARMUP, FLIGHT} from './warmup.js';
import {flyGated} from './gated.js';
import {freeze} from './snapshot.js';
export {TransitionTimeout};

/** Event data tag of a prepared Jump's own movement events. */
const JUMP = 'jump';

/** MapLibre's FlyToOptions, plus per-call plugin options. */
export type PreparedFlyToOptions = FlyToOptions & {
  /** false runs MapLibre's own flyTo for this call. Default true. */
  prepared?: boolean;
  /** Overrides the controller's maxHoldMs for this flight. */
  maxHoldMs?: number;
};

/** MapLibre's JumpToOptions, plus per-call plugin options. */
export type PreparedJumpToOptions = JumpToOptions & {
  /** false runs MapLibre's own jumpTo for this call. Default true. */
  prepared?: boolean;
};

export type CameraRequest =
  | {kind: 'jump'; camera: PreparedJumpToOptions}
  | {kind: 'fly'; camera: PreparedFlyToOptions};

export interface PreparedCameraMapOptions {
  /** Replace map.flyTo on this map instance, so existing calls, fitBounds and controls fly prepared. Default true. */
  override?: boolean;
  /** Deadline for Jump readiness and for tracing a Fly, in milliseconds. Default 5000. */
  maxWaitMs?: number;
  /**
   * Deadline for a Fly's warm-up after play(), in milliseconds: the time coarse route tiles may take to load behind
   * the frozen view before the flight starts anyway. Default 15000.
   */
  maxPrepareMs?: number;
  /** Maximum lifetime of an unplayed, already prepared transition. Default 10000. */
  holdMs?: number;
  /** Jump: use render for continuously repainting maps; idle otherwise includes placement and fading. */
  readiness?: 'idle' | 'render';
  /** Jump: optional content check at the destination, evaluated at MapLibre idle. */
  acceptFrame?: AcceptFrame;
  /** Total time one flight may lose to slowing down for coverage before it returns to native pace, in milliseconds. Default 2000. */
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
  /** Flights: real time lost to slowing down for late tiles (0 means native pace throughout). */
  heldMs?: number;
  /** Flights: frames that showed a pose without coverage. Nonzero means the user may have seen background. */
  forcedAdvances?: number;
  /** Flights: lowest speed reached, from 0 (stopped) to 1 (native pace). */
  minSpeed?: number;
}

export interface PreparedTransition {
  readonly result: Readonly<TransitionResult>;
  play(): Promise<TransitionResult>;
  cancel(): void;
}

declare module 'maplibre-gl' {
  interface Map {
    /** Added by preparedCamera(map): MapLibre's flyTo arguments; resolves when the prepared flight ends. */
    flyToPC(options: PreparedFlyToOptions, eventData?: object): Promise<TransitionResult>;
    /** Added by preparedCamera(map): MapLibre's jumpTo arguments; resolves once the destination is fully rendered. */
    jumpToPC(options: PreparedJumpToOptions, eventData?: object): Promise<TransitionResult>;
  }
}

const PLAY = Symbol('play');
type InternalTransition = PreparedTransition & {[PLAY]?: (calledAt: number) => Promise<TransitionResult>};
type Job = {kind: 'fly' | 'jump'; controller: AbortController; flying: boolean; clean: (() => void)[]; expiry?: ReturnType<typeof setTimeout>};
type Settings = Required<Omit<PreparedCameraMapOptions, 'acceptFrame'>> & Pick<PreparedCameraMapOptions, 'acceptFrame'>;
const abortError = (reason: string) => new DOMException(reason, 'AbortError');
const installed = new WeakSet<LibreMap>();
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** MapLibre would apply this flyTo at once (animate:false, duration 0, reduced motion): no route to prepare. */
const instantly = (camera: FlyToOptions) => camera.animate === false || camera.duration === 0 || (!camera.essential && reducedMotion());

/**
 * The coverage gate counts tiles in MapLibre's out-of-view cache as placeholders. MapLibre draws them in
 * place of a loading tile from 6.21.0 on; earlier 6.x releases would show background where the gate saw coverage.
 */
function requireSupportedVersion(map: LibreMap) {
  const [major = 0, minor = 0] = String(map.version).split('.').map(Number);
  if (major !== 6 || minor < 21)
    throw new RangeError(`MapLibre Prepared Camera needs MapLibre GL JS 6.21 or a later 6.x release; this map is ${map.version}.`);
}

const cameraChanged = (a: ReturnType<typeof readCamera>, b: ReturnType<typeof readCamera>) =>
  a.center.lng !== b.center.lng || a.center.lat !== b.center.lat || a.zoom !== b.zoom || a.bearing !== b.bearing ||
  a.pitch !== b.pitch || a.roll !== b.roll;

function numberOption(value: number, min: number, max: number, name: string) {
  if (!Number.isFinite(value) || value < min || value > max) throw new RangeError(name);
  return value;
}

function settings(options: PreparedCameraMapOptions): Settings {
  for (const key of ['flightWaitMs', 'syncCameraDuringPlayback'])
    if (key in options) throw new TypeError(`${key} was removed in 0.3.0: Fly no longer records frames (see the README migration notes).`);
  const readiness = options.readiness ?? 'idle';
  if (!['idle', 'render'].includes(readiness)) throw new RangeError('readiness');
  return {override: options.override ?? true, readiness, acceptFrame: options.acceptFrame,
    maxWaitMs: numberOption(options.maxWaitMs ?? 5000, 1, 120000, 'maxWaitMs'),
    maxPrepareMs: numberOption(options.maxPrepareMs ?? 15000, 1, 120000, 'maxPrepareMs'),
    holdMs: numberOption(options.holdMs ?? 10000, 1, 120000, 'holdMs'),
    maxHoldMs: numberOption(options.maxHoldMs ?? 2000, 0, 60000, 'maxHoldMs')};
}

/** Separates the plugin's per-call options from the camera options MapLibre receives. */
function split<T extends PreparedFlyToOptions | PreparedJumpToOptions>(options: T) {
  const {prepared, ...camera} = copyCamera(options) as T & {maxHoldMs?: number};
  const {maxHoldMs, ...rest} = camera as typeof camera & {maxHoldMs?: number};
  return {prepared, maxHoldMs, camera: rest as Omit<T, 'prepared' | 'maxHoldMs'>};
}

/** The second argument is MapLibre's eventData, or (0.3 style) an AbortSignal. */
const second = (value: unknown) => value instanceof AbortSignal
  ? {signal: value, eventData: {}} : {signal: undefined, eventData: (value ?? {}) as object};

/**
 * Prepared camera transitions on an application's own map. Installs map.flyToPC and map.jumpToPC and,
 * unless override is false, replaces map.flyTo on this instance. uninstall() restores the map.
 */
export class PreparedCameraController extends EventTarget {
  readonly map: LibreMap;
  readonly #options: Settings;
  readonly #coverage: Coverage;
  readonly #nativeFlyTo: (options: FlyToOptions, eventData?: object) => unknown;
  readonly #nativeJumpTo: (options: JumpToOptions, eventData?: object) => unknown;
  readonly #restore: (() => void)[] = [];
  #job?: Job;
  #probe?: Probe;
  #disposed = false;
  #busy = 0;
  #busyBefore: string | null = null;

  constructor(map: LibreMap, options: PreparedCameraMapOptions = {}) {
    super();
    const config = settings(options);
    requireSupportedVersion(map);
    if (installed.has(map)) throw new Error('preparedCamera() is already installed on this map; call uninstall() first.');
    this.map = map;
    this.#options = config;
    const fly = map.flyTo, jump = map.jumpTo;
    this.#nativeFlyTo = (camera, eventData) => fly.call(map, camera, eventData);
    this.#nativeJumpTo = (camera, eventData) => jump.call(map, camera, eventData);
    this.#coverage = new Coverage(map);
    installed.add(map);
    const define = (name: 'flyTo' | 'fitBounds' | 'flyToPC' | 'jumpToPC' | 'stop', value: unknown) => {
      const own = Object.getOwnPropertyDescriptor(map, name);
      Object.defineProperty(map, name, {value, configurable: true, writable: true});
      this.#restore.push(() => {
        if (own) Object.defineProperty(map, name, own);
        else delete (map as unknown as Record<string, unknown>)[name];
      });
    };
    define('flyToPC', (camera: PreparedFlyToOptions, eventData?: object) => this.flyTo(camera, eventData));
    define('jumpToPC', (camera: PreparedJumpToOptions, eventData?: object) => this.jumpTo(camera, eventData));
    if (config.override) define('flyTo', (camera: PreparedFlyToOptions, eventData?: object) => {
      const plain = split(camera ?? {}).camera as FlyToOptions;
      // Calls MapLibre applies at once stay synchronous, exactly as without the plugin.
      if (camera?.prepared === false || instantly(plain)) { this.cancel(); return this.#nativeFlyTo(plain, eventData); }
      // MapLibre's contract: return the map at once and never reject. Interruptions are normal.
      const calledAt = performance.now();
      this.prepare({kind: 'fly', camera}, undefined, eventData).then(
        (prepared: InternalTransition) => (prepared[PLAY] ? prepared[PLAY](calledAt) : prepared.play()).catch(error => {
          if ((error as Error)?.name !== 'AbortError') map.fire('error', {error});
        }),
        error => {
          if ((error as Error)?.name === 'AbortError') return;
          // Preparing failed before anything moved (a slow style, no spare WebGL context): fly natively, as MapLibre would.
          console.warn('Prepared camera: flying natively because preparation failed.', error);
          try { this.#nativeFlyTo(plain, eventData); } catch (nativeError) { map.fire('error', {error: nativeError}); }
        });
      return map;
    });
    // map.stop() ends a pending flight too, also while it is still being prepared or warmed up.
    if (config.override) {
      const stop = map.stop;
      define('stop', (...args: unknown[]) => {
        if (this.#job?.kind === 'fly') this.cancel();
        return (stop as (...a: unknown[]) => LibreMap).apply(map, args);
      });
    }
    // MapLibre 6.21 runs fitBounds on an internal camera object, so a non-linear fit never reaches map.flyTo.
    // This is its _fitInternal on public methods: the fitted camera, then the caller's options, then flyTo.
    if (config.override) {
      const fit = map.fitBounds;
      define('fitBounds', (bounds: Parameters<LibreMap['fitBounds']>[0], options?: PreparedFlyToOptions & Parameters<LibreMap['fitBounds']>[1], eventData?: object) => {
        if (options?.linear || options?.prepared === false) return fit.call(map, bounds, options && split(options).camera, eventData);
        const fitted = map.cameraForBounds(bounds, options);
        if (!fitted) return map;
        const merged: Record<string, unknown> = {...fitted, ...options};
        if (merged.absolutePadding) { merged.padding = fitted.padding; delete merged.absolutePadding; } else delete merged.padding;
        return (map.flyTo as (o: object, e?: object) => LibreMap)(merged, eventData);
      });
    }
    const removed = () => this.uninstall();
    map.once('remove', removed);
    this.#restore.push(() => map.off('remove', removed));
  }

  /** Cancel speculation, or stop an active flight or jump. */
  cancel(): void { if (this.#job) this.#abort(this.#job, abortError('Transition cancelled')); }

  #abort(job: Job, reason: unknown) {
    if (this.#job !== job) return;
    this.#job = undefined;
    job.controller.abort(reason);
    for (const release of job.clean.splice(0)) release();
    if (job.flying) this.map.stop();
  }

  #settle(job: Job) {
    job.flying = false;
    if (this.#job === job) this.#job = undefined;
    for (const release of job.clean.splice(0)) release();
  }

  /** map.jumpToPC: freeze the view, jump behind it and reveal the destination once it is fully rendered. */
  async jumpTo(camera: PreparedJumpToOptions, eventDataOrSignal?: object | AbortSignal): Promise<TransitionResult> {
    const {signal, eventData} = second(eventDataOrSignal);
    if (camera?.prepared === false) {
      this.cancel();
      this.#nativeJumpTo(split(camera).camera, eventData);
      return Object.freeze({mode: 'jump', reason: 'instant', samplesReady: 0, preparationMs: 0});
    }
    return (await this.prepare({kind: 'jump', camera}, signal, eventData)).play();
  }

  /** map.flyToPC: MapLibre's own flyTo on this map, with coverage held ahead of the camera. */
  async flyTo(camera: PreparedFlyToOptions, eventDataOrSignal?: object | AbortSignal): Promise<TransitionResult> {
    const calledAt = performance.now();
    const {signal, eventData} = second(eventDataOrSignal);
    if (camera?.prepared === false) {
      this.cancel();
      this.#nativeFlyTo(split(camera).camera, eventData);
      return Object.freeze({mode: 'instant', reason: 'instant', samplesReady: 0, preparationMs: 0});
    }
    const prepared: InternalTransition = await this.prepare({kind: 'fly', camera}, signal, eventData);
    return prepared[PLAY] ? prepared[PLAY](calledAt) : prepared.play();
  }

  /** Trace a flight ahead of confirmation; play() then warms up and flies. A Jump does its work on play(). */
  async prepare(input: CameraRequest, external?: AbortSignal, eventData: object = {}): Promise<PreparedTransition> {
    if (this.#disposed) throw new Error('This prepared camera was uninstalled.');
    external?.throwIfAborted();
    const {camera, maxHoldMs} = split(input.camera);
    this.cancel();
    const map = this.map;
    const origin = readCamera(map);
    const job: Job = {kind: input.kind, controller: new AbortController(), flying: false, clean: []};
    this.#job = job;
    const signal = job.controller.signal;
    const externalAbort = () => this.#abort(job, external?.reason);
    external?.addEventListener('abort', externalAbort, {once: true});
    job.clean.push(() => external?.removeEventListener('abort', externalAbort));
    const started = performance.now();
    const expiry = job.expiry = setTimeout(() => this.#abort(job, abortError('The prepared transition expired')), this.#options.holdMs);
    job.clean.push(() => clearTimeout(expiry));
    const container = map.getContainer();
    // Touch, wheel or keys end a Fly at any stage, also mid-flight, and discard a Jump not yet played,
    // before MapLibre starts its own gesture.
    const onInput = () => this.#abort(job, abortError('The camera was moved by user input'));
    for (const event of ['pointerdown', 'wheel', 'keydown']) container.addEventListener(event, onInput, {capture: true, passive: true});
    const stopInput = () => { for (const event of ['pointerdown', 'wheel', 'keydown']) container.removeEventListener(event, onInput, true); };
    job.clean.push(stopInput);
    if (input.kind === 'jump') {
      const result: TransitionResult = Object.freeze({mode: 'jump', reason: 'requested', samplesReady: 0, preparationMs: 0});
      let played: Promise<TransitionResult> | undefined;
      // While the jump plays, input lands on its snapshot instead.
      return {result, cancel: () => this.#abort(job, abortError('Transition cancelled')),
        play: () => played ??= (clearTimeout(expiry), stopInput(), this.#snapshotJump(job, camera as JumpToOptions, eventData))};
    }
    // A traced flight starts from this pose and is sized for this viewport: any change before play() invalidates it.
    const cancel = () => this.#abort(job, abortError('The origin or user intent changed'));
    const moved = () => { if (cameraChanged(origin, readCamera(map))) cancel(); };
    // The first style.load of a map created moments ago is not a style change.
    let styleLoaded = map.getStyle() !== undefined;
    const restyled = () => { if (styleLoaded) cancel(); styleLoaded = true; };
    map.on('move', moved); map.on('resize', cancel); map.on('style.load', restyled); map.on('webglcontextlost', cancel);
    const stopOriginWatch = () => {
      map.off('move', moved); map.off('resize', cancel); map.off('style.load', restyled); map.off('webglcontextlost', cancel);
    };
    job.clean.push(stopOriginWatch);
    const deadline = started + this.#options.maxWaitMs;
    try {
      // The trace reads the live style's layers and sources.
      await styleParsed(map, signal, deadline);
      this.#probe ??= new Probe(container, map);
      const flight = camera as FlyToOptions;
      const duration = await this.#probe.measure(map, flight, signal, deadline);
      signal.throwIfAborted();
      if (duration === undefined) return this.#instant(job, flight, eventData, started, stopOriginWatch);
      const ease = easingFunction(map, flight);
      const poses = await this.#probe.trace(map, flight, duration, ease, signal);
      signal.throwIfAborted();
      return this.#gatedFlight(job, flight, eventData, maxHoldMs ?? this.#options.maxHoldMs, duration, ease, poses, started, stopOriginWatch);
    } catch (error) {
      this.#abort(job, error);
      throw error;
    }
  }

  /** The view freezes, the real map jumps behind the snapshot, and the snapshot goes once the destination is rendered. */
  async #snapshotJump(job: Job, camera: JumpToOptions, eventData: object): Promise<TransitionResult> {
    const map = this.map, signal = job.controller.signal, started = performance.now();
    const deadline = started + this.#options.maxWaitMs, origin = readCamera(map), container = map.getContainer();
    const tag = {...eventData, preparedCamera: JUMP};
    let snapshot: HTMLCanvasElement | undefined, takenOver = false;
    if (this.#busy++ === 0) { this.#busyBefore = container.getAttribute('aria-busy'); container.setAttribute('aria-busy', 'true'); }
    try {
      signal.throwIfAborted();
      snapshot = await freeze(map, signal, deadline, true);
      // Input lands on the snapshot: it cancels the jump instead of moving a map the user can't see.
      const cancel = () => this.#abort(job, abortError('The jump was cancelled by user input'));
      // A resize fires movestart too, after the container changed size. Any other movestart is the app moving the camera,
      // also an animation that has not changed the camera yet.
      const size = () => container.clientWidth + 'x' + container.clientHeight;
      let lastSize = size();
      const interrupted = (event: unknown) => {
        if ((event as {preparedCamera?: unknown}).preparedCamera === JUMP) return;
        if (size() !== lastSize) { lastSize = size(); return; }
        takenOver = true;
        this.#abort(job, abortError('The camera was moved'));
      };
      const lost = () => this.#abort(job, new Error('The graphics context was lost during the jump.'));
      // A destination tile that fails would show background: treat it as a failed jump (the origin comes back).
      const failed = (event: {error?: unknown; tile?: unknown; sourceId?: unknown}) => {
        if (event.tile || event.sourceId) this.#abort(job, event.error instanceof Error ? event.error : new Error('A map tile failed to load.'));
      };
      // MapLibre reports some failed tiles (a 404 among them) only through sourcedata, and can then still go idle.
      const errored = (event: {tile?: {state?: string}}) => {
        if (event.tile?.state === 'errored') this.#abort(job, new Error('A requested map tile is unavailable.'));
      };
      const shot = snapshot;
      shot.addEventListener('pointerdown', cancel); shot.addEventListener('wheel', cancel, {passive: true});
      container.addEventListener('keydown', cancel, true);
      map.on('movestart', interrupted); map.on('webglcontextlost', lost); map.on('error', failed); map.on('sourcedata', errored);
      job.clean.push(() => {
        shot.removeEventListener('pointerdown', cancel); shot.removeEventListener('wheel', cancel);
        container.removeEventListener('keydown', cancel, true);
        map.off('movestart', interrupted); map.off('webglcontextlost', lost); map.off('error', failed); map.off('sourcedata', errored);
      });
      this.#nativeJumpTo({...camera}, tag);
      await waitForView(map, 'destination', signal, deadline, this.#options);
      signal.throwIfAborted();
      this.#settle(job);
      return Object.freeze({mode: 'jump', reason: 'requested', samplesReady: 0, preparationMs: performance.now() - started});
    } catch (error) {
      this.#abort(job, error);
      // Never reveal a half-loaded destination: go back to the origin behind the snapshot. Not when someone else moved
      // the camera, a newer transition replaced this one (it starts from here), or the map is going away.
      const superseded = this.#job !== undefined && this.#job !== job;
      if (snapshot && !takenOver && !superseded && !this.#disposed) {
        this.#nativeJumpTo({...origin}, tag);
        await rendered(map, new AbortController().signal, performance.now() + this.#options.maxWaitMs, 'render').catch(() => {});
      }
      throw error;
    } finally {
      snapshot?.remove();
      if (--this.#busy === 0) {
        if (this.#busyBefore === null) container.removeAttribute('aria-busy'); else container.setAttribute('aria-busy', this.#busyBefore);
      }
    }
  }

  /** A traced flight: warm coarse tiles behind a snapshot, then fly natively with the coverage gate. */
  #gatedFlight(job: Job, camera: FlyToOptions, eventData: object, maxHoldMs: number, duration: number,
    ease: (t: number) => number, poses: Pose[], started: number, stopOriginWatch: () => void): InternalTransition {
    const signal = job.controller.signal;
    const prepared: TransitionResult = Object.freeze({mode: 'flight', reason: 'requested', samplesReady: poses.length,
      preparationMs: performance.now() - started, durationMs: duration});
    let played: Promise<TransitionResult> | undefined;
    const play = async (calledAt: number): Promise<TransitionResult> => {
      signal.throwIfAborted();
      // holdMs limits how long a prepared flight may wait for play(), not how long it may take once played.
      clearTimeout(job.expiry);
      stopOriginWatch();
      const map = this.map;
      job.flying = true;
      // Any camera change that is not ours ends the flight where it is.
      const interrupted = (event: unknown) => {
        const source = (event as {preparedCamera?: unknown}).preparedCamera;
        if (source !== FLIGHT && source !== WARMUP) this.#abort(job, abortError('The camera was moved'));
      };
      const restyled = () => this.#abort(job, abortError('The style changed'));
      map.on('movestart', interrupted);
      map.on('style.load', restyled);
      job.clean.push(() => { map.off('movestart', interrupted); map.off('style.load', restyled); });
      await warmUp(map, this.#coverage, this.#probe!, poses, signal, performance.now() + this.#options.maxPrepareMs, eventData,
        (covered, total) => this.dispatchEvent(new CustomEvent('flightprepare', {detail: {covered, total}})));
      const flight = await flyGated(map, camera, duration, poses, this.#coverage, ease, {maxHoldMs, signal,
        eventData: {...eventData, preparedCamera: FLIGHT},
        nativeFlyTo: this.#nativeFlyTo,
        onProgress: k => this.dispatchEvent(new CustomEvent('flightprogress', {detail: {k}})),
        onHold: (heldMs, forced) => this.dispatchEvent(new CustomEvent('flighthold', {detail: {heldMs, forced, reason: 'late-tile'}})),
        // Whoever ended our segment owns the camera now. A camera call made inside a MapLibre event listener
        // is already scheduled when our moveend arrives, so stopping here would cut it off.
        onTakenOver: () => { job.flying = false; this.#abort(job, abortError('The camera was moved')); },
        // Settle before the final moveend, so a transition chained from that event doesn't cancel this one.
        onFinish: () => this.#settle(job)});
      this.#settle(job);
      return Object.freeze({...prepared, clickToMotionMs: flight.firstMoveAt - calledAt,
        stretch: (flight.lastMoveAt - flight.firstMoveAt) / duration, heldMs: flight.heldMs, forcedAdvances: flight.forcedAdvances, minSpeed: flight.minSpeed});
    };
    const run = (calledAt: number) => played ??= play(calledAt).catch(error => { this.#abort(job, error); throw error; });
    return {result: prepared, cancel: () => this.#abort(job, abortError('Transition cancelled')),
      play: () => run(performance.now()), [PLAY]: run};
  }

  /** MapLibre would not animate: run its own flyTo on the visible map, exactly as the caller asked. */
  #instant(job: Job, camera: FlyToOptions, eventData: object, started: number, stopOriginWatch: () => void): PreparedTransition {
    const result: TransitionResult = Object.freeze({mode: 'instant', reason: 'instant', samplesReady: 0,
      preparationMs: performance.now() - started});
    let played: Promise<TransitionResult> | undefined;
    const play = async () => {
      job.controller.signal.throwIfAborted();
      stopOriginWatch();
      this.#settle(job);
      this.#nativeFlyTo({...camera}, eventData);
      return result;
    };
    return {result, cancel: () => this.#abort(job, abortError('Transition cancelled')),
      play: () => played ??= play().catch(error => { this.#abort(job, error); throw error; })};
  }

  /** Stops any transition, removes the probe and listeners, and restores the map's own methods. */
  uninstall(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.cancel();
    for (const restore of this.#restore.splice(0).reverse()) restore();
    this.#probe?.remove();
    this.#probe = undefined;
    this.#coverage.release();
    installed.delete(this.map);
  }
}

/** One line on an existing map: prepared flyTo (and flyToPC, jumpToPC) with MapLibre's own arguments. */
export function preparedCamera(map: LibreMap, options?: PreparedCameraMapOptions): PreparedCameraController {
  return new PreparedCameraController(map, options);
}

export interface PreparedCameraOptions extends Omit<PreparedCameraMapOptions, 'override'> {
  /** Return a MapLibre Map inside the supplied element. */
  createMap: (container: HTMLElement, initialCamera?: JumpToOptions) => LibreMap;
}

/**
 * @deprecated since 0.4.0: create the map yourself and call preparedCamera(map). This wrapper creates one
 * map through createMap and never replaces it, so onActiveChange listeners are never called.
 */
export class PreparedCamera extends PreparedCameraController {
  readonly #element: HTMLDivElement;

  constructor(host: HTMLElement, options: PreparedCameraOptions) {
    settings(options);
    const element = host.ownerDocument.createElement('div');
    element.style.cssText = 'position:relative;width:100%;height:100%';
    host.append(element);
    let map: LibreMap | undefined;
    try {
      map = options.createMap(element);
      super(map, {...options, override: false});
    } catch (error) {
      try { map?.remove(); } finally { element.remove(); }
      throw error;
    }
    this.#element = element;
  }

  /** @deprecated The map is never replaced since 0.4.0. */
  onActiveChange(_listener: (map: LibreMap, previous: LibreMap) => void): () => void { return () => {}; }

  /** Uninstalls and removes the map this wrapper created. */
  destroy(): void {
    this.uninstall();
    try { this.map.remove(); } finally { this.#element.remove(); }
  }
}
