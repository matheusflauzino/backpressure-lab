import { nowMs } from '../clock';
export class PspError extends Error {
  constructor(public kind: 'rate_limited' | 'timeout') {
    super(kind);
  }
}

export interface PspResult {
  approved: boolean;
}

export interface Psp {
  charge(idempotencyKey: string): Promise<PspResult>;
}

export interface PspOptions {
  tps: number;
  baseLatencyMs: number;
  declineRate: number;
  onCall?: () => void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Simulated PSP.
 *  - more than `tps` accepted calls inside the same 1 s window -> 429 (still occupies capacity for one round trip)
 *  - capacity = tps * baseLatency (calls in flight it can serve at base latency);
 *    above that, latency grows proportionally to inflight/capacity. This is what
 *    triggers client timeouts -> retries -> more load (the positive feedback loop).
 *  - idempotent by key: a call that finished after the client gave up is replayed.
 */
export class PspSim implements Psp {
  private windowStart = 0;
  private windowCount = 0;
  private inflightCount = 0;
  private epoch = 0;
  private settled = new Map<string, PspResult>();
  private pending = new Map<string, Promise<PspResult>>();

  constructor(
    private opts: PspOptions,
    private now: () => number = nowMs,
  ) {}

  get inflight(): number {
    return this.inflightCount;
  }

  async charge(key: string): Promise<PspResult> {
    this.opts.onCall?.();

    const done = this.settled.get(key);
    if (done) {
      await sleep(this.opts.baseLatencyMs);
      return done;
    }
    const running = this.pending.get(key);
    if (running) return running;

    const t = this.now();
    if (t - this.windowStart >= 1000) {
      this.windowStart = t;
      this.windowCount = 0;
    }
    if (this.windowCount >= this.opts.tps) {
      // A rejection still costs a round trip AND occupies PSP capacity while it
      // lasts: that is how overload at the PSP degrades the calls it does accept.
      const epoch = this.epoch;
      this.inflightCount++;
      await sleep(this.opts.baseLatencyMs);
      if (epoch === this.epoch) this.inflightCount--;
      throw new PspError('rate_limited');
    }
    this.windowCount++;

    const p = this.serve(key);
    this.pending.set(key, p);
    return p;
  }

  private async serve(key: string): Promise<PspResult> {
    const epoch = this.epoch;
    this.inflightCount++;
    const capacity = Math.max(1, (this.opts.tps * this.opts.baseLatencyMs) / 1000);
    const latency = this.opts.baseLatencyMs * Math.max(1, this.inflightCount / capacity);
    await sleep(latency);
    const result: PspResult = { approved: Math.random() >= this.opts.declineRate };
    if (epoch === this.epoch) {
      this.inflightCount--;
      this.pending.delete(key);
      this.settled.set(key, result);
    }
    return result;
  }

  reset(): void {
    this.epoch++;
    this.windowStart = 0;
    this.windowCount = 0;
    this.inflightCount = 0;
    this.settled.clear();
    this.pending.clear();
  }
}
