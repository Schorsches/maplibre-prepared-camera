import type {FlyToOptions, JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {styleReady, TransitionTimeout} from './readiness.js';
import {copyCamera, readCamera, waitForView, type AcceptFrame} from './flight.js';
export type {AcceptFrame, View} from './flight.js';
import {recordFlight, playRecording} from './recording.js';
import {Probe} from './probe.js';
export {TransitionTimeout};

export type CameraRequest =
  | {kind: 'jump'; camera: JumpToOptions}
  | {kind: 'fly'; camera: FlyToOptions};

export interface PreparedCameraOptions {
  /** Return a fresh MapLibre Map inside the supplied element. Configure both maps identically. */
  createMap: (container: HTMLElement, initialCamera?: JumpToOptions) => LibreMap;
  /** Deadline for destination readiness and handoff, in milliseconds. Default 5000. */
  maxWaitMs?: number;
  /** Time available for recording all flight frames, in addition to destination preparation. Default 120000. */
  flightWaitMs?: number;
  /** Synchronize live geographic overlays during playback. Use false for a canvas-only basemap. Default true. */
  syncCameraDuringPlayback?: boolean;
  /** Maximum lifetime of an unplayed, already prepared transition. Default 10000. */
  holdMs?: number;
  /** Use render for continuously repainting maps; idle otherwise includes placement and fading. */
  readiness?: 'idle' | 'render';
  /** Optional content check at the current camera, evaluated at MapLibre idle. */
  acceptFrame?: AcceptFrame;
}

export interface TransitionResult {
  /** instant: MapLibre would not animate this flyTo (reduced motion, animate false, maxDuration), so it ran natively. */
  mode: 'jump' | 'flight' | 'instant';
  /** Flight duration in milliseconds as MapLibre resolves it, for flights. */
  durationMs?: number;
  reason: 'requested' | 'instant';
  samplesReady: number;
  preparationMs: number;
}

export interface PreparedTransition {
  readonly result: Readonly<TransitionResult>;
  play(): Promise<TransitionResult>;
  cancel(): void;
}

type Surface = {map: LibreMap; element: HTMLDivElement};
type Job = {controller: AbortController; stage?: Surface; previous?: Surface; flying: boolean; clean: (() => void)[]};
const abortError = (reason: string) => new DOMException(reason, 'AbortError');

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
    this.#options = {...options, readiness, syncCameraDuringPlayback: options.syncCameraDuringPlayback ?? true,
      flightWaitMs: numberOption(options.flightWaitMs ?? 120000, 1, 600000, 'flightWaitMs'),
      maxWaitMs: numberOption(options.maxWaitMs ?? 5000, 1, 120000, 'maxWaitMs'),
      holdMs: numberOption(options.holdMs ?? 10000, 1, 120000, 'holdMs')};
    this.#root = host.ownerDocument.createElement('div');
    this.#root.style.cssText = 'position:relative;width:100%;height:100%;isolation:isolate';
    host.append(this.#root);
    try { this.#front = this.#surface(false); }
    catch (error) { this.#root.remove(); throw error; }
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
      const surface = {element, map: this.#options.createMap(element, initial)};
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
    if (job.previous) {
      const previous = job.previous;
      job.previous = undefined;
      if ((reason as Error | undefined)?.name !== 'AbortError' && !this.#disposed) {
        const failed = this.#front;
        this.#front = previous;
        hide(previous,false);
        hide(failed,true);
        this.dispatchEvent(new CustomEvent('activechange',{detail:{map:previous.map,previous:failed.map}}));
        queueMicrotask(()=>remove(failed));
      } else {
        remove(previous);
      }
    }
    if (job.stage) { remove(job.stage); job.stage = undefined; }
  }

  async jumpTo(camera: JumpToOptions, signal?: AbortSignal): Promise<TransitionResult> {
    return (await this.prepare({kind: 'jump', camera}, signal)).play();
  }

  async flyTo(camera: FlyToOptions, signal?: AbortSignal): Promise<TransitionResult> {
    return (await this.prepare({kind: 'fly', camera}, signal)).play();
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
    const stopOriginWatch = () => {
      originMap.off('move', cancel); originMap.off('resize', cancel);
      originMap.off('style.load', cancel); originMap.off('webglcontextlost', cancel);
    };
    originMap.on('move', cancel); originMap.on('resize', cancel);
    originMap.on('style.load', cancel); originMap.on('webglcontextlost', cancel);
    job.clean.push(stopOriginWatch);
    const started = performance.now();
    const deadline = started + this.#options.maxWaitMs;
    try {
      let flightDuration: number | undefined;
      if (request.kind === 'fly') {
        this.#probe ??= new Probe(this.#root, originMap);
        flightDuration = await this.#probe.measure(originMap, request.camera, signal, deadline);
        signal.throwIfAborted();
        if (flightDuration === undefined) return this.#instant(job, request.camera, started, stopOriginWatch);
        request.camera.duration = flightDuration;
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
      map.on('webglcontextlost', cancel);
      job.clean.push(() => { map.off('sourcedata',failedTile); map.off('error', onError); map.off('webglcontextlost', cancel); });
      await styleReady(map, signal, deadline);
      signal.throwIfAborted();
      map.jumpTo({...origin});
      if (request.kind === 'jump') map.jumpTo({...request.camera});
      else map.flyTo({...request.camera, animate: false, duration: 0});
      const wait = (view: 'origin' | 'destination', end: number) =>
        waitForView(map, view, signal, end, this.#options);
      await wait('destination', deadline);
      const destination = readCamera(map);
      const movie = request.kind === 'fly'
        ? await recordFlight(map, request.camera, origin, signal, performance.now()+this.#options.flightWaitMs,
          this.#options, (ready,total)=>this.dispatchEvent(new CustomEvent('preparationprogress',{detail:{ready,total}})))
        : undefined;
      signal.throwIfAborted();
      if(movie) job.clean.push(()=>{movie.frames.length=0;});
      // A caller-requested instant move may have been identified by native duration measurement.
      if(request.kind==='fly' && !movie) {
        map.jumpTo(destination);
        await wait('destination',performance.now()+this.#options.maxWaitMs);
      }
      const result: TransitionResult = Object.freeze({mode:movie?'flight':'jump',
        reason:request.kind==='fly'&&!movie?'instant':'requested',
        samplesReady:movie?.frames.length ?? 0, preparationMs:performance.now()-started,
        ...(flightDuration !== undefined ? {durationMs: flightDuration} : {})});
      const expiry = setTimeout(cancel, this.#options.holdMs);
      job.clean.push(() => clearTimeout(expiry));
      let played: Promise<TransitionResult> | undefined;
      const play = async (): Promise<TransitionResult> => {
        signal.throwIfAborted();
        clearTimeout(expiry);
        // Recheck the rendered view on consumption (the prepared handle may have been held).
        await wait(result.mode === 'flight' ? 'origin' : 'destination', performance.now() + this.#options.maxWaitMs);
        signal.throwIfAborted();
        stopOriginWatch();
        const focusWasOnMap = this.#front.element.contains(this.#root.ownerDocument.activeElement);
        const previous = this.#front;
        this.#front = stage;
        job.stage = undefined;
        hide(stage, false);
        hide(previous, true);
        if (focusWasOnMap) map.getCanvas().focus({preventScroll: true});
        if (movie) job.previous=previous;
        this.dispatchEvent(new CustomEvent('activechange', {detail: {map, previous: previous.map}}));
        if (!movie) remove(previous);
        signal.throwIfAborted();
        if (movie && request.kind === 'fly') {
          const tag = {};
          job.flying = true;
          // External programmatic moves and stop() must not resolve as a completed flight.
          const interrupted = (e: unknown) => {
            if ((e as {preparedCamera?: object}).preparedCamera !== tag) {
              job.flying = false;
              cancel();
            }
          };
          map.on('movestart', interrupted);
          job.clean.push(() => map.off('movestart', interrupted));
          await playRecording(map,movie,request.camera,signal,destination,this.#options.maxWaitMs,this.#options,tag,
            ()=>{ job.flying=false; cancel(); },
            (index,total)=>this.dispatchEvent(new CustomEvent('flightframe',{detail:{index,total}})));
          job.flying=false;
          if (job.previous) { remove(job.previous); job.previous=undefined; }
        }
        signal.throwIfAborted();
        this.#job = undefined;
        for (const release of job.clean.splice(0)) release();
        return result;
      };
      return {result, cancel, play: () => played ??= play().catch(error => { this.#abort(job, error); throw error; })};
    } catch (error) {
      this.#abort(job, error);
      throw error;
    }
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
