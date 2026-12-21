/**
 * The flight's speed: how many milliseconds of the traced flight play per real millisecond. It never jumps:
 * it changes by at most ACCEL per millisecond, so slowing down for a late tile and speeding up again are
 * both smooth. The camera always follows MapLibre's own path; only its pace changes.
 */
export interface Governor {
  /** Current speed, 0 (stopped) to 1 (native pace). */
  speed: number;
  /** Real time lost to slowing down so far: the sum of (1 - speed) * dt. */
  lostMs: number;
  /** Lowest speed reached. */
  minSpeed: number;
  /** The lost-time budget is spent: the flight ignores late tiles and returns to native pace. */
  givenUp: boolean;
}

/** From native pace to a stop in 400 ms of real time, covering 200 ms of the traced flight. */
export const ACCEL = 1 / 400;
/** When a gap turns up closer than a normal stop allows, brake up to this many times harder. */
const EMERGENCY = 3;
/** How far ahead, in milliseconds of the traced flight, the governor looks for a late tile. */
export const LOOKAHEAD_MS = 1000;

export function startGovernor(gapMs: number, budgetMs: number): Governor {
  let speed = Math.min(1, Math.sqrt(2 * ACCEL * Math.max(0, gapMs)));
  // A start too slow to recover from within the budget would overspend it: start at native pace instead.
  if ((1 - speed) ** 2 / (2 * ACCEL) >= budgetMs) speed = 1;
  return {speed, lostMs: 0, minSpeed: speed, givenUp: false};
}

/**
 * Advances the speed by one frame of dt real milliseconds. gapMs is the distance, in traced-flight
 * milliseconds, to the first pose not yet covered (Infinity when the lookahead is clear). The target speed
 * is the fastest one from which a stop before the gap is still possible at ACCEL.
 */
export function govern(state: Governor, dt: number, gapMs: number, budgetMs: number): Governor {
  // Two frames can share a timestamp (coarse timers): nothing to advance.
  if (!(dt > 0)) return state;
  // Easing back up from speed s loses (1 - s)^2 / (2 ACCEL) more, so give up early enough to stay within the budget.
  const givenUp = state.givenUp || state.lostMs + (1 - state.speed) ** 2 / (2 * ACCEL) >= budgetMs;
  const target = givenUp ? 1 : Math.min(1, Math.sqrt(2 * ACCEL * Math.max(0, gapMs - state.speed * dt)));
  const stopping = state.speed * state.speed / (2 * ACCEL);
  const brake = !givenUp && gapMs < stopping ? EMERGENCY * ACCEL : ACCEL;
  let speed = target > state.speed ? Math.min(target, state.speed + ACCEL * dt) : Math.max(target, state.speed - brake * dt);
  // Frames are discrete: never step past the gap, unless that would take more than an emergency brake. A gap that
  // turns up closer than that (a tile lost about 70 ms of flight ahead) is passed smoothly and counted as forced.
  if (!givenUp) speed = Math.min(speed, Math.max(gapMs / dt, state.speed - EMERGENCY * ACCEL * dt));
  return {speed, lostMs: state.lostMs + (1 - speed) * dt, minSpeed: Math.min(state.minSpeed, speed), givenUp};
}
