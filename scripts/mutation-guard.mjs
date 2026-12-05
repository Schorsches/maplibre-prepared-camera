// Applies each mutant to the built dist, runs the user-visible audit suite and expects it to fail.
// A surviving mutant means the tests can pass while the user sees a broken transition.
import {readFile, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';

const mutants = [
  {name: 'coverage gate disabled', file: 'dist/gated.js',
    find: 'const covered = (pose) => pose.tiles', replace: 'const covered = (pose) => true || pose.tiles'},
  {name: 'warm-up skipped', file: 'dist/warmup.js',
    find: 'if (!uncovered(coverage, poses))\n        return { views: 0 };', replace: 'return { views: 0 };'},
  {name: 'warm-up snapshot hidden', file: 'dist/warmup.js',
    find: 'z-index:1;pointer-events:none', replace: 'z-index:1;pointer-events:none;visibility:hidden'},
  {name: 'final traced pose skipped', file: 'dist/gated.js',
    find: ' live.jumpTo({ ...poses.at(-1).camera }, options.eventData);', replace: ''},
  {name: 'style change ignored', file: 'dist/index.js',
    find: "map.on('style.load', restyled);", replace: ''},
  {name: 'Jump stage context loss reported as cancellation', file: 'dist/index.js',
    find: "const contextLost = () => onError({ error: new Error('The graphics context of the prepared map was lost.') });",
    replace: 'const contextLost = cancel;'},
  {name: 'resize cancels a prepared Jump', file: 'dist/index.js',
    find: "const resized = () => { if (request.kind === 'fly')", replace: 'const resized = () => { if (true)'},
];

const specs = process.argv.length > 2 ? process.argv.slice(2) : ['tests/audit.spec.mjs', 'tests/gated-fly.spec.mjs', 'tests/fly-lifecycle.spec.mjs', 'tests/jump.spec.mjs'];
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
if (!applicable) { console.error('No mutant applies to this build: update scripts/mutation-guard.mjs.'); process.exit(1); }
if (survivors.length) { console.error('Surviving or stale mutants: ' + survivors.join(', ')); process.exit(1); }
console.log(applicable + ' mutants killed');
