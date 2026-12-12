// Applies each mutant to the built dist, runs the user-visible audit suite and expects it to fail.
// A surviving mutant means the tests can pass while the user sees a broken transition.
import {readFile, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';

const mutants = [
  {name: 'coverage gate disabled', file: 'dist/gated.js',
    find: 'const covered = (pose) => poseCovered(pose, coverage);', replace: 'const covered = (pose) => true;'},
  {name: 'warm-up skipped', file: 'dist/warmup.js',
    find: 'if (!poses.some(pending))\n        return { views: 0 };', replace: 'return { views: 0 };'},
  {name: 'warm-up trusts stale cached coverage', file: 'dist/warmup.js',
    find: 'key => keys?.has(key) ?? false', replace: '() => true'},
  {name: 'snapshot hidden (warm-up and jump)', file: 'dist/snapshot.js',
    find: "z-index:1;pointer-events:' + (interactive", replace: "z-index:1;visibility:hidden;pointer-events:' + (interactive"},
  {name: 'final traced pose skipped', file: 'dist/gated.js',
    find: 'live.jumpTo({ ...end, elevation: undefined }, options.eventData);', replace: ';'},
  {name: 'style change before play ignored', file: 'dist/index.js',
    find: "map.on('style.load', restyled);\n        map.on('webglcontextlost', cancel);", replace: "map.on('webglcontextlost', cancel);"},
  {name: 'style change mid-flight ignored', file: 'dist/index.js',
    find: "map.on('style.load', restyled);\n            job.clean.push(", replace: 'job.clean.push('},
  {name: 'evicted tiles still count as coverage', file: 'dist/coverage.js',
    find: 'this.#watchEviction(map, sourceId);', replace: ''},
  {name: 'takeover stops a camera call made inside a listener', file: 'dist/index.js',
    find: 'onTakenOver: () => { job.flying = false;', replace: 'onTakenOver: () => {'},
  {name: 'trace before the live style loads', file: 'dist/index.js',
    find: 'await styleParsed(map, signal, deadline);', replace: ''},
  {name: 'probe ignores the live map limits', file: 'dist/probe.js',
    find: '    #sync(live) {', replace: '    #sync(live) { return;'},
  {name: 'warm-up timeout rejects the Fly', file: 'dist/warmup.js',
    find: 'if (error instanceof TransitionTimeout) {\n                        outOfTime = true;', replace: 'if (false) {\n                        outOfTime = true;'},
  {name: 'map.flyTo not replaced', file: 'dist/index.js',
    find: "define('flyTo', (camera, eventData) => {", replace: "void ('flyTo', (camera, eventData) => {"},
  {name: 'map.fitBounds not replaced', file: 'dist/index.js',
    find: "define('fitBounds', (bounds, options, eventData) => {", replace: "void ('fitBounds', (bounds, options, eventData) => {"},
  {name: 'app eventData dropped from the flight', file: 'dist/index.js',
    find: 'eventData: { ...eventData, preparedCamera: FLIGHT },', replace: 'eventData: { preparedCamera: FLIGHT },'},
  {name: 'warm-up moves audible to listeners', file: 'dist/warmup.js',
    find: 'if (data?.preparedCamera === WARMUP && type && MOVEMENT.test(type)) {', replace: 'if (false) {'},
  {name: 'cancelled jump keeps the half-loaded destination', file: 'dist/index.js',
    find: 'this.#nativeJumpTo({ ...origin }, tag);', replace: ''},
  {name: 'jump reveals over failed tiles', file: 'dist/index.js',
    find: 'const failed = (event) => {', replace: 'const failed = (event) => { return;'},
  {name: 'jump context loss reported as cancellation', file: 'dist/index.js',
    find: "const lost = () => this.#abort(job, new Error('The graphics context was lost during the jump.'));",
    replace: "const lost = () => this.#abort(job, abortError('lost'));"},
  {name: 'resize during a jump treated as takeover', file: 'dist/index.js',
    find: 'if (size() !== lastSize) {', replace: 'if (false) {'},
  {name: 'warm-up zoom skips the style update', file: 'dist/warmup.js',
    find: 'restyle(this);', replace: 'this.setRenderWorldCopies(this.getRenderWorldCopies());'},
  {name: 'superseded jump jumps back', file: 'dist/index.js',
    find: 'const superseded = this.#job !== undefined && this.#job !== job;', replace: 'const superseded = false;'},
  {name: 'removed map still reverts the jump', file: 'dist/index.js',
    find: '!superseded && !this.#disposed)', replace: '!superseded)'},
  {name: 'map.stop() ignores a flight being prepared', file: 'dist/index.js',
    find: "if (this.#job?.kind === 'fly')", replace: 'if (false)'},
  {name: 'instant flyTo made asynchronous', file: 'dist/index.js',
    find: '|| instantly(plain)) {', replace: ') {'},
  {name: 'failed preparation does not fly natively', file: 'dist/index.js',
    find: 'try {\n                        this.#nativeFlyTo(plain, eventData);', replace: 'try {'},
  {name: "a jump clears the app's own aria-busy", file: 'dist/index.js',
    find: "if (this.#busyBefore === null)", replace: 'if (true)'},
  {name: 'speed jumps instead of easing', file: 'dist/governor.js',
    find: 'Math.min(target, state.speed + ACCEL * dt) : Math.max(target, state.speed - brake * dt)', replace: 'target : target'},
  {name: 'prepared expiry aborts a playing flight', file: 'dist/index.js',
    find: '            clearTimeout(job.expiry);', replace: ''},
  {name: 'warm-up keeps the short Jump deadline', file: 'dist/index.js',
    find: 'performance.now() + this.#options.maxPrepareMs, eventData', replace: 'performance.now() + this.#options.maxWaitMs, eventData'},
  {name: 'warm-up skips the verification passes', file: 'dist/warmup.js',
    find: 'const PASSES = 3;', replace: 'const PASSES = 1;'},
];

const specs = process.argv.length > 2 ? process.argv.slice(2) : ['tests/audit.spec.mjs', 'tests/gated-fly.spec.mjs', 'tests/fly-lifecycle.spec.mjs', 'tests/jump.spec.mjs', 'tests/review.spec.mjs', 'tests/attach.spec.mjs', 'tests/governor.spec.mjs'];
let applicable = 0, survivors = [];
for (const m of mutants) {
  let original;
  try { original = await readFile(m.file, 'utf8'); } catch { console.log('STALE', m.name); survivors.push(m.name + ' (missing file)'); continue; }
  if (!original.includes(m.find)) { console.log('STALE', m.name); survivors.push(m.name + ' (stale)'); continue; }
  applicable++;
  await writeFile(m.file, original.replace(m.find, m.replace));
  try {
    const run = spawnSync('npx', ['playwright', 'test', ...specs, '--trace', 'off', '--reporter=dot'], {encoding: 'utf8'});
    const killed = run.status !== 0;
    console.log(killed ? 'kill' : 'SURVIVED', m.name);
    if (!killed) survivors.push(m.name);
  } finally { await writeFile(m.file, original); }
}
if (!applicable) { console.log('GUARD FAILED: no mutant applies to this build: update scripts/mutation-guard.mjs.'); process.exit(1); }
if (survivors.length) { console.log('GUARD FAILED: surviving or stale mutants: ' + survivors.join(', ')); process.exit(1); }
console.log(applicable + ' mutants killed');
