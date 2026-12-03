/**
 * Where the pause of a service sits (V140). Twin of the static helpers of
 * `ProcessingTimeSection` in the app: same proposal, same way of making it fit
 * when the service gets shorter.
 */
export interface Pause {
  /** Minutes from the start of the service. */
  start: number;
  /** How long it lasts. */
  minutes: number;
}

/** A slot of work before, one of pause and one to finish. */
export function pauseFits(duration: number, step: number): boolean {
  return duration >= step * 3;
}

/** What is proposed when switched on: after the first quarter, half the service long. */
export function suggestedPause(duration: number, step: number): Pause {
  const quarter = Math.ceil(duration / 4 / step) * step;
  const start = Math.max(step, quarter);
  const half = Math.floor(duration / 2 / step) * step;
  const room = duration - start - step;
  return { start, minutes: half < step ? step : Math.min(half, room) };
}

/** The same pause moved so it fits in `duration`, or null if none fits any more. */
export function fitPause(pause: Pause, duration: number, step: number): Pause | null {
  if (!pauseFits(duration, step)) return null;
  let { start, minutes } = pause;
  if (start + minutes + step > duration) minutes = duration - start - step;
  if (minutes < step) {
    minutes = step;
    start = duration - minutes - step;
  }
  return { start, minutes };
}
