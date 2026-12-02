/** Piecewise-linear arrival rate: [durationS, rateAtEnd]. Starts at `start` req/s. */
export interface Scenario {
  name: string;
  description: string;
  start: number;
  segments: Array<[durationS: number, endRate: number]>;
}

export const scenarios: Record<string, Scenario> = {
  peak: {
    name: 'peak',
    description: '5 req/s 20s, ramp to 42 over 10s, hold 60s, back to 5 for 30s',
    start: 5,
    segments: [[20, 5], [10, 42], [60, 42], [0.001, 5], [30, 5]],
  },
  stress: {
    name: 'stress',
    description: '5 req/s 20s, jump to 80 req/s (2x PSP) for 60s',
    start: 5,
    segments: [[20, 5], [0.001, 80], [60, 80]],
  },
  burst: {
    name: 'burst',
    description: '5 req/s, burst of 150 req/s for 10s, back to 5 req/s',
    start: 5,
    segments: [[20, 5], [0.001, 150], [10, 150], [0.001, 5], [60, 5]],
  },
  recovery: {
    name: 'recovery',
    description: '80 req/s for 30s, then 5 req/s for 90s',
    start: 80,
    segments: [[30, 80], [0.001, 5], [90, 5]],
  },
};

export function totalDuration(s: Scenario): number {
  return s.segments.reduce((acc, [d]) => acc + d, 0);
}

export function rateAt(s: Scenario, tS: number): number {
  let from = s.start;
  let t0 = 0;
  for (const [dur, to] of s.segments) {
    if (tS < t0 + dur) return from + ((to - from) * (tS - t0)) / dur;
    from = to;
    t0 += dur;
  }
  return from;
}
