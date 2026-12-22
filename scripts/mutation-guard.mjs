// Applies each mutant to a private copy of the built plugin, runs the user-visible specs there and expects them to
// fail. A surviving mutant means the tests can pass while the user sees a broken transition.
// Usage: node scripts/mutation-guard.mjs [name pattern]. JOBS sets how many copies run side by side (default 3).
import {cp, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const mutants = [
  {name: 'coverage gate disabled', first: 'gated-fly', file: 'dist/gated.js',
    find: 'const covered = (pose) => poseCovered(pose, coverage);', replace: 'const covered = (pose) => true;'},
  {name: 'warm-up skipped', first: 'audit', file: 'dist/warmup.js',
    find: 'if (!poses.some(pending))\n        return { views: 0 };', replace: 'return { views: 0 };'},
  {name: 'warm-up trusts stale cached coverage', first: 'gated-fly', file: 'dist/warmup.js',
    find: 'key => keys?.has(key) ?? false', replace: '() => true'},
  {name: 'snapshot hidden (warm-up and jump)', first: 'audit', file: 'dist/snapshot.js',
    find: "z-index:1;pointer-events:' + (interactive", replace: "z-index:1;visibility:hidden;pointer-events:' + (interactive"},
  {name: 'final traced pose skipped', first: 'fly-lifecycle', file: 'dist/gated.js',
    find: 'options.nativeJumpTo({ ...end, elevation: undefined }, options.eventData);', replace: ';'},
  {name: 'style change before play ignored', first: 'attach', file: 'dist/index.js',
    find: "map.on('style.load', restyled);\n        map.on('webglcontextlost', outdated);", replace: "map.on('webglcontextlost', outdated);"},
  {name: 'style change mid-flight still gates on the old tiles', first: 'app-rules', file: 'dist/index.js',
    find: 'const restyled = () => { job.ungated = true; };', replace: 'const restyled = () => { };'},
  {name: 'evicted tiles still count as coverage', first: 'review', file: 'dist/coverage.js',
    find: 'this.#watchEviction(map, sourceId);', replace: ''},
  {name: 'takeover stops a camera call made inside a listener', first: 'review', file: 'dist/index.js',
    find: 'onTakenOver: () => { job.flying = false;', replace: 'onTakenOver: () => {'},
  {name: 'trace before the live style loads', first: 'review', file: 'dist/index.js',
    find: 'await styleParsed(map, signal, deadline);', replace: ''},
  {name: 'probe ignores the live map limits', first: 'app-rules', file: 'dist/probe.js',
    find: '    #sync(live) {', replace: '    #sync(live) { return;'},
  {name: 'warm-up timeout rejects the Fly', first: 'review', file: 'dist/warmup.js',
    find: 'if (error instanceof TransitionTimeout)\n                    break;', replace: 'if (false) break;'},
  {name: 'map.flyTo not replaced', first: 'attach', file: 'dist/index.js',
    find: "define('flyTo', flyTo);", replace: ';'},
  {name: 'map.fitBounds not replaced', first: 'attach', file: 'dist/index.js',
    find: "define('fitBounds', (bounds, options, eventData) => {", replace: "void ('fitBounds', (bounds, options, eventData) => {"},
  {name: 'app eventData dropped from the flight', first: 'attach', file: 'dist/index.js',
    find: 'eventData: { ...eventData, preparedCamera: FLIGHT },', replace: 'eventData: { preparedCamera: FLIGHT },'},
  {name: 'warm-up moves audible to listeners', first: 'attach', file: 'dist/warmup.js',
    find: 'if (data?.preparedCamera === WARMUP && type && MOVEMENT.test(type)) {', replace: 'if (false) {'},
  {name: 'cancelled jump keeps the half-loaded destination', first: 'jump', file: 'dist/index.js',
    find: 'this.#place({ ...origin }, tag);', replace: ''},
  {name: 'jump reveals over failed tiles', first: 'jump', file: 'dist/index.js',
    find: 'const failed = (event) => {', replace: 'const failed = (event) => { return;'},
  {name: 'jump context loss reported as cancellation', first: 'jump', file: 'dist/index.js',
    find: "const lost = () => this.#abort(job, new Error('The graphics context was lost during the jump.'));",
    replace: "const lost = () => this.#abort(job, abortError('lost'));"},
  {name: 'resize during a jump treated as takeover', first: 'jump', file: 'dist/index.js',
    find: 'if (tagOf(event) === JUMP || this.#resizing)', replace: 'if (tagOf(event) === JUMP)'},
  {name: 'warm-up zoom skips the style update', first: 'attach', file: 'dist/warmup.js',
    find: 'restyle(this);', replace: 'this.setRenderWorldCopies(this.getRenderWorldCopies());'},
  {name: 'superseded jump jumps back', first: 'jump', file: 'dist/index.js',
    find: 'const superseded = this.#job !== undefined && this.#job !== job;', replace: 'const superseded = false;'},
  {name: 'removed map still reverts the jump', first: 'jump', file: 'dist/index.js',
    find: '!superseded && !this.#disposed)', replace: '!superseded)'},
  {name: 'map.stop() ignores a flight being prepared', first: 'attach', file: 'dist/index.js',
    find: "if (this.#job?.kind === 'fly' && !this.#resizing)", replace: 'if (false)'},
  {name: 'instant flyTo made asynchronous', first: 'attach', file: 'dist/index.js',
    find: 'if (instantly(plain)) {', replace: 'if (false) {'},
  {name: 'failed preparation does not fly natively', first: 'attach', file: 'dist/index.js',
    find: "return this.#flyNatively(job, camera, eventData, 'failed');", replace: 'throw error;'},
  {name: "a jump clears the app's own aria-busy", first: 'jump', file: 'dist/index.js',
    find: "if (this.#busyBefore === null)", replace: 'if (true)'},
  {name: 'speed jumps instead of easing', first: 'governor', file: 'dist/governor.js',
    find: 'Math.min(target, state.speed + ACCEL * dt) : Math.max(target, state.speed - brake * dt)', replace: 'target : target'},
  {name: 'prepared expiry aborts a playing flight', first: 'governor', file: 'dist/index.js',
    find: 'const watching = [() => clearTimeout(expiry), ', replace: 'const watching = ['},
  {name: 'warm-up keeps the short Jump deadline', first: 'gated-fly', file: 'dist/index.js',
    find: 'const end = performance.now() + this.#options.maxPrepareMs;', replace: 'const end = performance.now() + this.#options.maxWaitMs;'},
  {name: 'a resize ends a flight being prepared', file: 'dist/index.js',
    find: 'if (!this.#resizing && tagOf(event) !== WARMUP)', replace: 'if (tagOf(event) !== WARMUP)'},
  {name: 'an outdated route is not prepared again', file: 'dist/index.js',
    find: 'if (!attempt.outdated() || performance.now() >= end)', replace: 'if (true)'},
  {name: 'a new style before motion does not outdate the route', file: 'dist/index.js',
    find: "map.on('styledataloading', again);\n        map.on('style.load', again);", replace: ''},
  {name: 'any input ends a flight being prepared', file: 'dist/input.js',
    find: '&& movesCamera(map, event))', replace: ')'},
  {name: 'gestures during the warm-up are ignored', file: 'dist/input.js',
    find: 'if (surface.contains(event.target)', replace: 'if (false'},
  {name: 'isMoving ignores a pending flight', file: 'dist/index.js',
    find: 'this.#pending() || isMoving.call(map)', replace: 'isMoving.call(map)'},
  {name: 'app camera calls start from the hidden warm-up view', file: 'dist/warmup.js',
    find: '            takeOver();', replace: ''},
  {name: 'uninstall during the warm-up brings the plugin back', file: 'dist/warmup.js',
    find: "if (Object.getOwnPropertyDescriptor(live, name)?.value !== guarded)", replace: 'if (false)'},
  {name: 'map.jumpTo not replaced', file: 'dist/index.js',
    find: 'if (config.override.jumpTo)', replace: 'if (false)'},
  {name: 'map.jumpTo reveals before the tiles arrive', file: 'dist/jump.js',
    find: '!(map.areTilesLoaded() || complete())', replace: 'false'},
  {name: 'map.jumpTo waits for data that never rests', file: 'dist/jump.js',
    find: '!(map.areTilesLoaded() || complete())', replace: '!map.loaded()'},
  {name: 'a follow loop freezes the map', file: 'dist/jump.js',
    find: 'if (this.#stream > 1)', replace: 'if (false)'},
  {name: 'a gesture does not reveal the map after map.jumpTo', file: 'dist/jump.js',
    find: 'const gesture = onGesture(map, done);', replace: 'const gesture = () => { };'},
  {name: 'the copy for map.jumpTo announces idle at the origin', file: 'dist/snapshot.js',
    find: "return type === 'render' || type === 'idle' ? this", replace: 'return false ? this'},
  {name: 'raised markers show through the frozen jump', file: 'dist/snapshot.js',
    find: "surface.style.isolation = 'isolate';", replace: ''},
  {name: 'copied radio buttons uncheck the originals', file: 'dist/snapshot.js',
    find: "radio.removeAttribute('name');", replace: ';'},
  {name: 'a flight does not wait for the frozen jump before it', file: 'dist/index.js',
    find: 'await this.#jump.revealed(attempt.signal);', replace: ''},
  {name: 'probe ignores zoomSnap', first: 'app-rules', file: 'dist/probe.js',
    find: 'p.setZoomSnap(live.getZoomSnap());', replace: ''},
  {name: 'poses are not checked against the live camera rules', first: 'app-rules', file: 'dist/route.js',
    find: 'conform(live, added, eventData, jumpTo);', replace: ''},
  {name: 'fast stretches of the route are not traced densely', first: 'app-rules', file: 'dist/route.js',
    find: 'const parts = Math.min(8,', replace: 'const parts = Math.min(1,'},
  {name: 'the flight waits for tiles nobody loads', first: 'app-rules', file: 'dist/gated.js',
    find: '|| !poseArriving(poses[i], coverage)', replace: ''},
  {name: 'probe ignores the field of view', first: 'app-rules', file: 'dist/probe.js',
    find: 'if (p.getVerticalFieldOfView() !== live.getVerticalFieldOfView())', replace: 'if (false)'},
  {name: 'minZoom clamps the warm-up', first: 'app-rules', file: 'dist/warmup.js',
    find: 'live.setMinZoom(zoom);', replace: ''},
  {name: 'minZoom is not restored after the warm-up', first: 'app-rules', file: 'dist/warmup.js',
    find: 'live.setMinZoom(own);', replace: ';'},
  {name: 'instant flights show background', first: 'app-rules', file: 'dist/index.js',
    find: 'this.#jump.run(() => this.#nativeFlyTo(plain, eventData));', replace: 'this.#nativeFlyTo(plain, eventData);'},
  {name: 'flights start with a jerk', first: 'app-rules', file: 'dist/index.js',
    find: 'softStart: this.#options.softStart && !camera.easing', replace: 'softStart: false'},
  {name: 'soft start overrides the own easing', first: 'app-rules', file: 'dist/index.js',
    find: 'softStart: this.#options.softStart && !camera.easing', replace: 'softStart: this.#options.softStart'},
  {name: 'unsupported versions run prepared', file: 'dist/index.js',
    find: 'this.supported = isSupported(map);', replace: 'this.supported = true;'},
];

// A mutant runs its likely spec first (dropin when none is named), and the others only when it survives that one.
const SPECS = ['governor', 'app-rules', 'dropin', 'jump', 'fly-lifecycle', 'gated-fly', 'attach', 'review', 'audit'].map(name => `tests/${name}.spec.mjs`);
const root = fileURLToPath(new URL('../', import.meta.url));
const filter = new RegExp(process.argv[2] ?? ''), jobs = Math.max(1, Number(process.env.JOBS ?? 3));
const queue = mutants.filter(({name}) => filter.test(name)), survivors = [];
let killed = 0;

function run(dir, port, args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', ...args, '--trace', 'off', '--reporter=line'],
      {cwd: dir, env: {...process.env, PORT: String(port)}});
    let output = '';
    child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
    child.on('close', code => resolve({code, output}));
  });
}

async function worker(index) {
  const dir = await mkdtemp(join(tmpdir(), 'prepared-camera-mutants-')), port = 4300 + index;
  try {
    for (const path of ['dist', 'demo', 'tests', 'package.json', 'playwright.config.mjs']) await cp(join(root, path), join(dir, path), {recursive: true});
    await symlink(join(root, 'node_modules'), join(dir, 'node_modules'));
    // Without this, a broken setup would count as killing every mutant.
    const baseline = await run(dir, port, [...SPECS, `--shard=${index + 1}/${jobs}`, '--fully-parallel']);
    if (baseline.code !== 0) throw new Error('The unchanged build fails its own specs:\n' + baseline.output.slice(-3000));
    for (let mutant; (mutant = queue.shift());) {
      const file = join(dir, mutant.file), original = await readFile(file, 'utf8');
      if (!original.includes(mutant.find)) { console.log('STALE', mutant.name); survivors.push(mutant.name + ' (stale)'); continue; }
      await writeFile(file, original.replace(mutant.find, () => mutant.replace));
      const likely = `tests/${mutant.first ?? 'dropin'}.spec.mjs`;
      let {code, output} = await run(dir, port, [likely, '-x']);
      if (code === 0) ({code, output} = await run(dir, port, [...SPECS.filter(spec => spec !== likely), '-x']));
      await writeFile(file, original);
      // The specs have to fail; a run that could not start proves nothing.
      if (code !== 0 && /\d+ failed/.test(output)) { killed++; console.log('kill', mutant.name, '|', / 1\) (?:\[.*?\] › )?(\S+ › [^\n]*?)[ ─]*\n/.exec(output)?.[1] ?? ''); }
      else { console.log('SURVIVED', mutant.name); survivors.push(mutant.name); }
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
}

if (!queue.length) { console.log('GUARD FAILED: no mutant matches.'); process.exit(1); }
await Promise.all(Array.from({length: jobs}, (_, index) => worker(index)));
if (survivors.length) { console.log('GUARD FAILED: surviving or stale mutants: ' + survivors.join(', ')); process.exit(1); }
console.log(killed + ' mutants killed');
