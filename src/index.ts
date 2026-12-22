import type {FlyToOptions, JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {rendered, styleParsed, TransitionTimeout} from './readiness.js';
import {copyCamera, easingFunction, readCamera, unsnapped, waitForView, type AcceptFrame} from './flight.js';
import {movesCamera, onGesture} from './input.js';
import {PreparedJump} from './jump.js';
export type {AcceptFrame, View} from './flight.js';
import {Probe, type Pose} from './probe.js';
import {Coverage} from './coverage.js';
import {finishRoute, samples} from './route.js';
import {warmUp, WARMUP, FLIGHT} from './warmup.js';
import {flyGated} from './gated.js';
import {putCurtain, type Curtain} from './snapshot.js';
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
  /**
   * Which of the map's own methods to replace on this instance, so existing calls, controls and the hash option are
   * prepared. true (default) replaces flyTo, fitBounds and jumpTo, false none; an object switches them one by one.
   */
  override?: boolean | {flyTo?: boolean; fitBounds?: boolean; jumpTo?: boolean};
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
  /**
   * Ease into a flight from standstill, which adds up to 200 ms to it. false starts at MapLibre's own speed, about
   * 40 % of the average. Default true. A flight with its own easing always follows that easing.
   */
  softStart?: boolean;
}

export interface TransitionResult {
  /**
   * instant: MapLibre would not animate this flyTo (reduced motion, animate false, maxDuration), so it ran natively.
   * native: MapLibre's own move ran unprepared, because this MapLibre version is unsupported or preparing failed.
   */
  mode: 'jump' | 'flight' | 'instant' | 'native';
  /** Flight duration in milliseconds as MapLibre resolves it, for flights. */
  durationMs?: number;
  reason: 'requested' | 'instant' | 'unsupported' | 'failed';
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

type Job = {kind: 'fly' | 'jump'; controller: AbortController; clean: (() => void)[]; expiry?: ReturnType<typeof setTimeout>;
  /** The move was asked for, not just prepared: it now ends early only where a native move would. */
  committed: boolean;
  /** The flight itself is running on the visible map. */
  flying: boolean;
  /** The style changed mid-flight, so the traced route says nothing about the map any more. */
  ungated: boolean};
type Plan = {flight: FlyToOptions; duration: number | undefined; ease: (t: number) => number; poses: Pose[]; preparationMs: number};
type Settings = Required<Omit<PreparedCameraMapOptions, 'acceptFrame' | 'override'>> & Pick<PreparedCameraMapOptions, 'acceptFrame'> &
  {override: {flyTo: boolean; fitBounds: boolean; jumpTo: boolean}};
const abortError = (reason: string) => new DOMException(reason, 'AbortError');
const isAbort = (error: unknown) => (error as Error | undefined)?.name === 'AbortError';
const tagOf = (event: unknown) => (event as {preparedCamera?: unknown}).preparedCamera;
const installed = new WeakSet<LibreMap>();
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** MapLibre would apply this flyTo at once (animate:false, duration 0, reduced motion): no route to prepare. */
const instantly = (camera: FlyToOptions) => camera.animate === false || camera.duration === 0 || (!camera.essential && reducedMotion());

/**
 * The coverage gate counts tiles in MapLibre's out-of-view cache as placeholders. MapLibre draws them in
 * place of a loading tile from 6.21.0 on; earlier 6.x releases would show background where the gate saw coverage.
 */
function isSupported(map: LibreMap) {
  const [major = 0, minor = 0] = String(map.version).split('.').map(Number);
  return major === 6 && minor >= 21;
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
  const override = options.override ?? true, each = typeof override === 'object' ? override : {flyTo: override, fitBounds: override, jumpTo: override};
  return {override: {flyTo: each.flyTo ?? true, fitBounds: each.fitBounds ?? true, jumpTo: each.jumpTo ?? true}, readiness, acceptFrame: options.acceptFrame,
    softStart: options.softStart ?? true,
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
 * unless override says otherwise, replaces map.flyTo, map.fitBounds and map.jumpTo on this instance.
 * uninstall() restores the map. On a MapLibre version it doesn't support it leaves the map's own methods alone.
 */
export class PreparedCameraController extends EventTarget {
  readonly map: LibreMap;
  /** False on a MapLibre version older than 6.21 or newer than 6.x: every move then runs natively. */
  readonly supported: boolean;
  readonly #options: Settings;
  readonly #coverage: Coverage;
  readonly #nativeFlyTo: (options: FlyToOptions, eventData?: object) => unknown;
  readonly #nativeJumpTo: (options: JumpToOptions, eventData?: object) => unknown;
  /** The map's own jumpTo, to exactly the given camera also with zoomSnap. */
  readonly #place: (options: JumpToOptions, eventData?: object) => unknown;
  readonly #nativeStop: () => unknown;
  readonly #jump: PreparedJump;
  readonly #restore: (() => void)[] = [];
  #job?: Job;
  #probe?: Probe;
  #disposed = false;
  #resizing = false;
  #busy = 0;
  #busyBefore: string | null = null;

  constructor(map: LibreMap, options: PreparedCameraMapOptions = {}) {
    super();
    const config = settings(options);
    if (installed.has(map)) throw new Error('preparedCamera() is already installed on this map; call uninstall() first.');
    this.map = map;
    this.#options = config;
    this.supported = isSupported(map);
    const fly = map.flyTo, jump = map.jumpTo, stop = map.stop;
    this.#nativeFlyTo = (camera, eventData) => fly.call(map, camera, eventData);
    this.#nativeJumpTo = (camera, eventData) => jump.call(map, camera, eventData);
    this.#place = (camera, eventData) => unsnapped(map, () => jump.call(map, camera, eventData));
    this.#nativeStop = () => stop.call(map);
    this.#coverage = new Coverage(map);
    this.#jump = new PreparedJump(map, this.#coverage, this.#nativeJumpTo, config.maxWaitMs, () => this.#resizing);
    installed.add(map);
    const define = (name: 'flyTo' | 'fitBounds' | 'jumpTo' | 'flyToPC' | 'jumpToPC' | 'stop' | 'resize' | 'isMoving', value: unknown) => {
      const own = Object.getOwnPropertyDescriptor(map, name);
      Object.defineProperty(map, name, {value, configurable: true, writable: true});
      this.#restore.push(() => {
        if (own) Object.defineProperty(map, name, own);
        else delete (map as unknown as Record<string, unknown>)[name];
      });
    };
    define('flyToPC', (camera: PreparedFlyToOptions, eventData?: object) => this.flyTo(camera, eventData));
    define('jumpToPC', (camera: PreparedJumpToOptions, eventData?: object) => this.jumpTo(camera, eventData));
    const removed = () => this.uninstall();
    map.once('remove', removed);
    this.#restore.push(() => map.off('remove', removed));
    if (!this.supported) {
      console.warn(`MapLibre Prepared Camera needs MapLibre GL JS 6.21 or a later 6.x release; this map is ${map.version}. Its camera moves stay native.`);
      return;
    }
    this.#defineState(define);
    const flyTo = (camera: PreparedFlyToOptions, eventData?: object) => {
      const plain = split(camera ?? {}).camera as FlyToOptions;
      // Calls MapLibre applies at once stay synchronous, exactly as without the plugin.
      if (camera?.prepared === false) { this.cancel(); return this.#nativeFlyTo(plain, eventData); }
      // Only the old picture stays on top until the destination is drawn, as for map.jumpTo.
      if (instantly(plain)) { this.cancel(); this.#jump.run(() => this.#nativeFlyTo(plain, eventData)); return map; }
      // MapLibre's contract: return the map at once and never reject. Interruptions are normal.
      this.#fly(camera ?? {}, undefined, eventData).catch(error => { if (!isAbort(error)) map.fire('error', {error}); });
      return map;
    };
    if (config.override.flyTo) define('flyTo', flyTo);
    // MapLibre 6.21 runs fitBounds on an internal camera object, so a non-linear fit never reaches map.flyTo.
    // This is its _fitInternal on public methods: the fitted camera, then the caller's options, then flyTo.
    if (config.override.fitBounds) {
      const fit = map.fitBounds;
      define('fitBounds', (bounds: Parameters<LibreMap['fitBounds']>[0], options?: PreparedFlyToOptions & Parameters<LibreMap['fitBounds']>[1], eventData?: object) => {
        if (options?.linear || options?.prepared === false) return fit.call(map, bounds, options && split(options).camera, eventData);
        const fitted = map.cameraForBounds(bounds, options);
        if (!fitted) return map;
        const merged: Record<string, unknown> = {...fitted, ...options};
        if (merged.absolutePadding) { merged.padding = fitted.padding; delete merged.absolutePadding; } else delete merged.padding;
        return flyTo(merged as PreparedFlyToOptions, eventData);
      });
    }
    // setCenter, setZoom and MapLibre's other setters use its internal camera and never reach map.jumpTo.
    if (config.override.jumpTo) define('jumpTo', (camera: PreparedJumpToOptions, eventData?: object) => {
      const {prepared, camera: plain} = split(camera);
      // A transition under way hears the jump's movestart and ends, as for any other camera call.
      if (prepared === false) { this.#jump.reveal(); this.#nativeJumpTo(plain, eventData); }
      else this.#jump.jump(plain, eventData);
      return map;
    });
  }

  /** The map's own methods that have to know about a flight that was asked for but is not moving yet. */
  #defineState(define: (name: 'stop' | 'resize' | 'isMoving', value: unknown) => void) {
    const map = this.map, {resize, isMoving} = map;
    // map.stop() ends a pending flight too. map.resize() calls it as well, and a resize never ends a flight.
    define('stop', () => {
      if (this.#job?.kind === 'fly' && !this.#resizing) this.cancel();
      this.#nativeStop();
      return map;
    });
    define('resize', (...args: Parameters<LibreMap['resize']>) => {
      this.#resizing = true;
      try { return resize.apply(map, args); } finally { this.#resizing = false; }
    });
    // As after a native flyTo, the map counts as moving from the call on. MapLibre fires idle only on a map that
    // isn't moving, so idle also waits for the arrival.
    define('isMoving', () => this.#pending() || isMoving.call(map));
  }

  /** A flight was asked for and has not started moving. */
  #pending() { return this.#job?.kind === 'fly' && this.#job.committed && !this.#job.flying; }

  /** Cancel speculation, or stop an active flight or jump. */
  cancel(): void { if (this.#job) this.#abort(this.#job, abortError('Transition cancelled')); }

  #abort(job: Job, reason: unknown) {
    if (this.#job !== job) return;
    const pending = this.#pending();
    this.#job = undefined;
    job.controller.abort(reason);
    for (const release of job.clean.splice(0)) release();
    if (job.flying) this.#nativeStop();
    // The idle event held back while the flight was pending is due now.
    else if (pending && !this.#disposed) this.map.triggerRepaint();
  }

  #settle(job: Job) {
    job.flying = false;
    if (this.#job === job) this.#job = undefined;
    for (const release of job.clean.splice(0)) release();
  }

  /** Marks the container busy while a frozen view waits. Returns the release. */
  #markBusy() {
    const container = this.map.getContainer();
    if (this.#busy++ === 0) { this.#busyBefore = container.getAttribute('aria-busy'); container.setAttribute('aria-busy', 'true'); }
    return () => {
      if (--this.#busy > 0) return;
      if (this.#busyBefore === null) container.removeAttribute('aria-busy'); else container.setAttribute('aria-busy', this.#busyBefore);
    };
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
    const {signal, eventData} = second(eventDataOrSignal);
    if (camera?.prepared === false) {
      this.cancel();
      this.#nativeFlyTo(split(camera).camera, eventData);
      return Object.freeze({mode: 'instant', reason: 'instant', samplesReady: 0, preparationMs: 0});
    }
    return this.#fly(camera, signal, eventData);
  }

  /** Replaces the current transition with a new one. */
  #open(kind: Job['kind'], external?: AbortSignal): Job {
    if (this.#disposed) throw new Error('This prepared camera was uninstalled.');
    external?.throwIfAborted();
    this.cancel();
    const job: Job = {kind, controller: new AbortController(), committed: false, flying: false, ungated: false, clean: []};
    this.#job = job;
    const externalAbort = () => this.#abort(job, external?.reason);
    external?.addEventListener('abort', externalAbort, {once: true});
    job.clean.push(() => external?.removeEventListener('abort', externalAbort));
    return job;
  }

  /** A flight that was asked for: prepare and fly in one go. */
  async #fly(input: PreparedFlyToOptions, external?: AbortSignal, eventData: object = {}): Promise<TransitionResult> {
    const calledAt = performance.now();
    const {camera, maxHoldMs} = split(input);
    const job = this.#open('fly', external);
    job.committed = true;
    // MapLibre's flyTo starts by ending whatever moves the camera at that moment.
    if (this.map.isMoving()) this.#nativeStop();
    return this.#perform(job, camera as FlyToOptions, eventData, maxHoldMs ?? this.#options.maxHoldMs, calledAt);
  }

  /** Trace a flight ahead of confirmation; play() then warms up and flies. A Jump does its work on play(). */
  async prepare(input: CameraRequest, external?: AbortSignal, eventData: object = {}): Promise<PreparedTransition> {
    const {camera, maxHoldMs} = split(input.camera);
    const job = this.#open(input.kind, external);
    const map = this.map, signal = job.controller.signal;
    const expiry = job.expiry = setTimeout(() => this.#abort(job, abortError('The prepared transition expired')), this.#options.holdMs);
    const cancel = () => this.#abort(job, abortError('Transition cancelled'));
    // Whatever moves the camera or changes the map before play() makes the prepared handle pointless.
    const outdated = () => this.#abort(job, abortError('The origin or user intent changed'));
    const watching = [() => clearTimeout(expiry), onGesture(map, () => this.#abort(job, abortError('The camera was moved by user input')))];
    const release = () => { for (const stop of watching.splice(0)) stop(); };
    job.clean.push(release);
    let played: Promise<TransitionResult> | undefined;
    if (input.kind === 'jump') {
      const result: TransitionResult = Object.freeze({mode: 'jump', reason: 'requested', samplesReady: 0, preparationMs: 0});
      return {result, cancel, play: () => played ??= (release(), this.#snapshotJump(job, camera as JumpToOptions, eventData))};
    }
    const origin = this.supported ? readCamera(map) : undefined;
    const moved = () => { if (origin && cameraChanged(origin, readCamera(map))) outdated(); };
    // The first style.load of a map created moments ago is not a style change.
    let styleLoaded = map.getStyle() !== undefined;
    const restyled = () => { if (styleLoaded) outdated(); styleLoaded = true; };
    map.on('move', moved); map.on('resize', outdated); map.on('style.load', restyled); map.on('webglcontextlost', outdated);
    watching.push(() => { map.off('move', moved); map.off('resize', outdated); map.off('style.load', restyled); map.off('webglcontextlost', outdated); });
    const hold = maxHoldMs ?? this.#options.maxHoldMs;
    try {
      const plan = this.supported ? await this.#plan(camera as FlyToOptions, signal, performance.now() + this.#options.maxWaitMs) : undefined;
      signal.throwIfAborted();
      const instant = plan && plan.duration === undefined;
      return {cancel,
        result: Object.freeze({mode: !plan ? 'native' : instant ? 'instant' : 'flight', reason: !plan ? 'unsupported' : instant ? 'instant' : 'requested',
          samplesReady: plan?.poses.length ?? 0, preparationMs: plan?.preparationMs ?? 0, ...(plan?.duration !== undefined && {durationMs: plan.duration})}),
        play: () => {
          if (played) return played;
          const calledAt = performance.now();
          release();
          job.committed = true;
          return played = this.#perform(job, camera as FlyToOptions, eventData, hold, calledAt, plan);
        }};
    } catch (error) {
      this.#abort(job, error);
      throw error;
    }
  }

  /** Measures and traces the flight from the current view on the hidden probe. */
  async #plan(flight: FlyToOptions, signal: AbortSignal, deadline: number): Promise<Plan> {
    const map = this.map, started = performance.now();
    // The trace reads the live style's layers and sources.
    await styleParsed(map, signal, deadline);
    this.#probe ??= new Probe(map.getContainer(), map);
    const duration = await this.#probe.measure(map, flight, signal, deadline);
    signal.throwIfAborted();
    const ease = easingFunction(map, flight);
    const poses = duration === undefined ? [] : this.#probe.trace(map, flight, samples(duration, ease));
    signal.throwIfAborted();
    return {flight, duration, ease, poses, preparationMs: performance.now() - started};
  }

  /**
   * One try at getting ready to fly. The camera moving elsewhere ends the flight, as it ends a native one. A resize
   * or a new style only outdates the route: the signal aborts and outdated() tells the caller to try again.
   */
  #attempt(job: Job) {
    const map = this.map, controller = new AbortController(), {signal} = job.controller;
    let outdated = false;
    const ended = () => controller.abort(signal.reason);
    const again = () => { outdated = true; controller.abort(abortError('The map changed')); };
    const lost = () => controller.abort(new Error('The graphics context was lost.'));
    const moved = (event: unknown) => {
      if (!this.#resizing && tagOf(event) !== WARMUP) this.#abort(job, abortError('The camera was moved'));
    };
    if (signal.aborted) ended(); else signal.addEventListener('abort', ended, {once: true});
    const gesture = onGesture(map, () => this.#abort(job, abortError('The camera was moved by user input')));
    map.on('movestart', moved); map.on('resize', again); map.on('webglcontextlost', lost);
    map.on('styledataloading', again); map.on('style.load', again);
    return {signal: controller.signal, outdated: () => outdated, close: () => {
      gesture(); signal.removeEventListener('abort', ended);
      map.off('movestart', moved); map.off('resize', again); map.off('webglcontextlost', lost);
      map.off('styledataloading', again); map.off('style.load', again);
    }};
  }

  /**
   * Carries out a flight that was asked for: warm coarse tiles behind a snapshot, then fly natively with the coverage
   * gate. It reaches the destination unless something ends it that would end a native flight too: when the map changes
   * on the way it prepares again, and when preparing fails or takes too long it flies natively.
   */
  async #perform(job: Job, camera: FlyToOptions, eventData: object, maxHoldMs: number, calledAt: number, ready?: Plan): Promise<TransitionResult> {
    const {signal} = job.controller;
    if (!this.supported) return this.#flyNatively(job, camera, eventData, 'unsupported');
    let plan = ready, notBusy: (() => void) | undefined;
    try {
      signal.throwIfAborted();
      notBusy = this.#markBusy();
      const end = performance.now() + this.#options.maxPrepareMs;
      for (let done = false; !done;) {
        const attempt = this.#attempt(job);
        try {
          // A flight right after map.jumpTo starts from that destination: let the user see it first.
          await this.#jump.revealed(attempt.signal);
          plan ??= await this.#plan(camera, attempt.signal, Math.min(end, performance.now() + this.#options.maxWaitMs));
          attempt.signal.throwIfAborted();
          if (plan.duration !== undefined) plan = {...plan, poses: finishRoute(this.map, this.#probe!, plan.flight, plan.poses, eventData, this.#place)};
          if (plan.duration !== undefined) await warmUp(this.map, this.#coverage, this.#probe!, plan.poses, attempt.signal, end, {eventData,
            nativeJumpTo: this.#place,
            onTakenOver: () => this.#abort(job, abortError('The camera was moved')),
            onProgress: (covered, total) => this.dispatchEvent(new CustomEvent('flightprepare', {detail: {covered, total}}))});
          attempt.signal.throwIfAborted();
          done = true;
        } catch (error) {
          signal.throwIfAborted();
          if (!attempt.outdated() || performance.now() >= end) throw error;
          plan = undefined;
        } finally { attempt.close(); }
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      console.warn('Prepared camera: flying natively because preparation failed.', error);
      return this.#flyNatively(job, camera, eventData, 'failed');
    } finally { notBusy?.(); }
    return this.#flyPrepared(job, plan!, eventData, maxHoldMs, calledAt);
  }

  async #flyPrepared(job: Job, {flight: camera, duration, ease, poses, preparationMs}: Plan, eventData: object, maxHoldMs: number,
    calledAt: number): Promise<TransitionResult> {
    const map = this.map;
    if (duration === undefined) {
      // MapLibre would not animate: run its own flyTo on the visible map, exactly as the caller asked.
      this.#settle(job);
      this.#jump.run(() => this.#nativeFlyTo({...camera}, eventData));
      await this.#jump.revealed(new AbortController().signal);
      return Object.freeze({mode: 'instant', reason: 'instant', samplesReady: 0, preparationMs});
    }
    job.flying = true;
    // Any camera change that is not ours ends the flight where it is; gestures reach MapLibre's own handlers.
    const interrupted = (event: unknown) => { if (tagOf(event) !== FLIGHT) this.#abort(job, abortError('The camera was moved')); };
    const restyled = () => { job.ungated = true; };
    map.on('movestart', interrupted); map.on('styledataloading', restyled); map.on('style.load', restyled);
    job.clean.push(() => { map.off('movestart', interrupted); map.off('styledataloading', restyled); map.off('style.load', restyled); });
    try {
      const flight = await flyGated(map, camera, duration, poses, this.#coverage, ease, {maxHoldMs, softStart: this.#options.softStart && !camera.easing, signal: job.controller.signal,
        eventData: {...eventData, preparedCamera: FLIGHT},
        nativeFlyTo: this.#nativeFlyTo, nativeJumpTo: this.#place,
        ungated: () => job.ungated,
        onProgress: k => this.dispatchEvent(new CustomEvent('flightprogress', {detail: {k}})),
        onHold: (heldMs, forced) => this.dispatchEvent(new CustomEvent('flighthold', {detail: {heldMs, forced, reason: 'late-tile'}})),
        // Whoever ended our segment owns the camera now. A camera call made inside a MapLibre event listener
        // is already scheduled when our moveend arrives, so stopping here would cut it off.
        onTakenOver: () => { job.flying = false; this.#abort(job, abortError('The camera was moved')); },
        // Settle before the final moveend, so a transition chained from that event doesn't cancel this one.
        onFinish: () => this.#settle(job)});
      return Object.freeze({mode: 'flight', reason: 'requested', samplesReady: poses.length, preparationMs, durationMs: duration,
        clickToMotionMs: flight.firstMoveAt - calledAt, stretch: (flight.lastMoveAt - flight.firstMoveAt) / duration,
        heldMs: flight.heldMs, forcedAdvances: flight.forcedAdvances, minSpeed: flight.minSpeed});
    } catch (error) { this.#abort(job, error); throw error; }
  }

  /** MapLibre's own flyTo as a promise: resolves on arrival and rejects with AbortError when it is interrupted. */
  #flyNatively(job: Job, camera: FlyToOptions, eventData: object, reason: 'unsupported' | 'failed'): Promise<TransitionResult> {
    const map = this.map, {signal} = job.controller, easing = easingFunction(map, camera);
    return new Promise((resolve, reject) => {
      if (signal.aborted) throw signal.reason;
      // Stays undefined when MapLibre applies the flight at once.
      let progress: number | undefined;
      const cleanup = () => { signal.removeEventListener('abort', aborted); map.off('moveend', ended); };
      const aborted = () => { cleanup(); reject(signal.reason); };
      const ended = () => {
        cleanup();
        this.#settle(job);
        if (progress !== undefined && progress < 1) reject(abortError('The camera was moved'));
        else resolve(Object.freeze({mode: 'native', reason, samplesReady: 0, preparationMs: 0}));
      };
      signal.addEventListener('abort', aborted, {once: true});
      job.flying = true;
      map.on('moveend', ended);
      try { this.#nativeFlyTo({...camera, easing: t => { progress = t; return easing(t); }}, eventData); }
      catch (error) { cleanup(); this.#settle(job); reject(error); }
    });
  }

  /** The view freezes, the real map jumps behind the snapshot, and the snapshot goes once the destination is rendered. */
  async #snapshotJump(job: Job, camera: JumpToOptions, eventData: object): Promise<TransitionResult> {
    const map = this.map, signal = job.controller.signal, started = performance.now();
    if (!this.supported) {
      signal.throwIfAborted();
      this.#settle(job);
      this.#nativeJumpTo({...camera}, eventData);
      return Object.freeze({mode: 'native', reason: 'unsupported', samplesReady: 0, preparationMs: 0});
    }
    const deadline = started + this.#options.maxWaitMs, origin = readCamera(map), container = map.getContainer();
    const tag = {...eventData, preparedCamera: JUMP};
    let shot: Curtain | undefined, takenOver = false;
    const notBusy = this.#markBusy();
    try {
      signal.throwIfAborted();
      const {element: curtain} = shot = await putCurtain(map, signal, deadline);
      // Input lands on the curtain: what would move the map cancels the jump instead of moving a map the user can't see.
      const cancel = (event: Event) => { if (movesCamera(map, event)) this.#abort(job, abortError('The jump was cancelled by user input')); };
      const typed = (event: Event) => { if (map.getCanvasContainer().contains(event.target as Node | null)) cancel(event); };
      // Any movestart but ours and a resize's is the app moving the camera, also an animation that has not changed it yet.
      const interrupted = (event: unknown) => {
        if (tagOf(event) === JUMP || this.#resizing) return;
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
      curtain.addEventListener('pointerdown', cancel); curtain.addEventListener('wheel', cancel, {passive: true});
      container.addEventListener('keydown', typed, true);
      map.on('movestart', interrupted); map.on('webglcontextlost', lost); map.on('error', failed); map.on('sourcedata', errored);
      job.clean.push(() => {
        curtain.removeEventListener('pointerdown', cancel); curtain.removeEventListener('wheel', cancel);
        container.removeEventListener('keydown', typed, true);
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
      if (shot && !takenOver && !superseded && !this.#disposed) {
        this.#place({...origin}, tag);
        await rendered(map, new AbortController().signal, performance.now() + this.#options.maxWaitMs, 'render').catch(() => {});
      }
      throw error;
    } finally {
      shot?.remove();
      notBusy();
    }
  }

  /** Stops any transition, removes the probe and listeners, and restores the map's own methods. */
  uninstall(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.cancel();
    this.#jump.reveal();
    for (const restore of this.#restore.splice(0).reverse()) restore();
    this.#probe?.remove();
    this.#probe = undefined;
    this.#coverage.release();
    installed.delete(this.map);
  }
}

/** One line on an existing map: prepared flyTo, fitBounds and jumpTo (and flyToPC, jumpToPC) with MapLibre's own arguments. */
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
