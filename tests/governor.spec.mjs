import {test, expect} from '@playwright/test';
import {govern, startGovernor, ACCEL} from '../dist/governor.js';

/** Runs the governor at 60 fps; gapAt(v) gives the distance from traced-flight time v to the first gap. */
function simulate(gapAt, {frames = 600, budget = 2000, dt = 1000 / 60} = {}) {
  let v = 0, state = startGovernor(gapAt(0), budget);
  const speeds = [state.speed], positions = [0];
  for (let i = 0; i < frames; i++) {
    state = govern(state, dt, gapAt(v), budget);
    v += state.speed * dt;
    speeds.push(state.speed); positions.push(v);
  }
  return {state, speeds, positions};
}

test('speed never jumps: each frame changes it by at most the emergency brake, also when stopping for a gap', () => {
  const gap = 900; // a late tile 900 ms into the flight that never arrives
  const {speeds} = simulate(v => v <= gap ? gap - v : Infinity, {budget: 1e9});
  for (let i = 1; i < speeds.length; i++) expect(Math.abs(speeds[i] - speeds[i - 1])).toBeLessThanOrEqual(3 * ACCEL * 1000 / 60 + 1e-9);
});

test('the flight stops before a late tile and resumes smoothly once it arrives', () => {
  const gap = 900, arrives = 120; // frame at which the tile arrives
  let frame = 0;
  const {speeds, positions} = simulate(v => frame++ < arrives && v <= gap ? gap - v : Infinity, {frames: 300, budget: 1e9});
  const stop = speeds.findIndex(s => s === 0);
  expect(stop).toBeGreaterThan(0);
  expect(Math.max(...positions.slice(0, arrives))).toBeLessThanOrEqual(gap);
  expect(speeds.at(-1)).toBe(1);
  // Speeding up again is as gradual as a normal stop.
  for (let i = stop + 1; i < speeds.length; i++) expect(speeds[i] - speeds[i - 1]).toBeLessThanOrEqual(ACCEL * 1000 / 60 + 1e-9);
});

test('a clear lookahead keeps native pace and loses no time', () => {
  const {state, speeds} = simulate(() => Infinity);
  expect(speeds.every(s => s === 1)).toBe(true);
  expect(state.lostMs).toBe(0);
});

test('a gap that never fills costs at most the budget, then the flight returns to native pace', () => {
  const {state, speeds} = simulate(v => v < 900 ? 900 - v : 0, {budget: 1000});
  expect(state.givenUp).toBe(true);
  expect(state.lostMs).toBeLessThanOrEqual(1000 + 20);
  expect(speeds.at(-1)).toBe(1);
});

test('two frames with the same timestamp at a gap keep the speed finite', () => {
  const state = govern(startGovernor(0, 2000), 0, 0, 2000);
  expect(Number.isFinite(state.speed)).toBe(true);
});

test('a budget too small to recover from a slow start starts at native pace', () => {
  const state = startGovernor(0, 0);
  expect(state.speed).toBe(1);
});
