// Applies each mutant to the built dist, runs the user-visible audit suite and expects it to fail.
// A surviving mutant means the tests can pass while the user sees a broken transition.
import {readFile, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';

const mutants = [
  {name: 'flight surface hidden', file: 'dist/recording.js',
    find: "pointer-events:none';", replace: "pointer-events:none;visibility:hidden';"},
  {name: 'first frames frozen', file: 'dist/recording.js',
    find: 'ctx.drawImage(picture.source, 0, 0);', replace: 'if (i === 0 || i > 8) ctx.drawImage(picture.source, 0, 0);'},
  {name: 'playback at half speed', file: 'dist/recording.js',
    find: 'movie.duration / (limit - 1)', replace: '2 * movie.duration / (limit - 1)'},
];

const spec = process.argv[2] ?? 'tests/audit.spec.mjs';
let applicable = 0, survivors = [];
for (const m of mutants) {
  let original;
  try { original = await readFile(m.file, 'utf8'); } catch { console.log('n/a ', m.name); continue; }
  if (!original.includes(m.find)) { console.log('n/a ', m.name); continue; }
  applicable++;
  await writeFile(m.file, original.replace(m.find, m.replace));
  try {
    const run = spawnSync('npx', ['playwright', 'test', spec, '--trace', 'off', '--reporter=dot'], {encoding: 'utf8'});
    const killed = run.status !== 0;
    console.log(killed ? 'kill' : 'SURVIVED', m.name);
    if (!killed) survivors.push(m.name);
  } finally { await writeFile(m.file, original); }
}
if (!applicable) { console.error('No mutant applies to this build: update scripts/mutation-guard.mjs.'); process.exit(1); }
if (survivors.length) { console.error('Surviving mutants: ' + survivors.join(', ')); process.exit(1); }
console.log(applicable + ' mutants killed');
