export type Mode = 'naive' | 'backpressure';

export interface Config {
  mode: Mode;
  port: number;
  pspTps: number;
  pspBaseLatencyMs: number;
  pspTimeoutMs: number;
  pspDeclineRate: number;
  paymentMaxAttempts: number;
  drainTps: number;
  maxWaitS: number;
  naiveMaxConcurrency: number;
  bpMaxConcurrency: number;
  shedRatio: number;
  slaS: number;
  couponTtlS: number;
  logRequests: boolean;
}

type Env = Record<string, string | undefined>;

function num(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: Env = process.env): Config {
  const mode = env.MODE === 'backpressure' ? 'backpressure' : 'naive';
  return {
    mode,
    port: num(env, 'PORT', 3000),
    pspTps: num(env, 'PSP_TPS', 40),
    pspBaseLatencyMs: num(env, 'PSP_BASE_LATENCY_MS', 50),
    pspTimeoutMs: num(env, 'PSP_TIMEOUT_MS', 1000),
    pspDeclineRate: num(env, 'PSP_DECLINE_RATE', 0),
    paymentMaxAttempts: num(env, 'PAYMENT_MAX_ATTEMPTS', 3),
    drainTps: num(env, 'DRAIN_TPS', 32),
    maxWaitS: num(env, 'MAX_WAIT_S', 10),
    naiveMaxConcurrency: num(env, 'NAIVE_MAX_CONCURRENCY', 500),
    bpMaxConcurrency: num(env, 'BP_MAX_CONCURRENCY', 3),
    shedRatio: num(env, 'SHED_RATIO', 0.5),
    slaS: num(env, 'SLA_S', 15),
    couponTtlS: num(env, 'COUPON_TTL_S', 120),
    logRequests: env.LOG_REQUESTS === '1',
  };
}
