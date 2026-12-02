import { nowMs } from '../clock';
/** Events in the trailing 1 s window. */
class RateCounter {
  private stamps: number[] = [];
  private head = 0;
  constructor(private now: () => number) {}

  mark(): void {
    this.stamps.push(this.now());
  }

  perSec(): number {
    const cutoff = this.now() - 1000;
    while (this.head < this.stamps.length && (this.stamps[this.head] as number) < cutoff) this.head++;
    if (this.head > 4096) {
      this.stamps = this.stamps.slice(this.head);
      this.head = 0;
    }
    return this.stamps.length - this.head;
  }

  clear(): void {
    this.stamps = [];
    this.head = 0;
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] as number;
}

export class Metrics {
  accepted = 0;
  rejected429 = 0;
  couponConflicts = 0;
  paidCount = 0;
  failedCount = 0;
  pspErrors = 0;
  pspCalls = 0;
  recommendationsServed = 0;
  recommendationsShed = 0;
  private withinSla = 0;
  private latencies: number[] = [];
  private pspCallRate: RateCounter;
  private pspErrorRate: RateCounter;
  private paidRate: RateCounter;

  constructor(
    private slaMs: number,
    private now: () => number = nowMs,
  ) {
    this.pspCallRate = new RateCounter(now);
    this.pspErrorRate = new RateCounter(now);
    this.paidRate = new RateCounter(now);
  }

  pspCall(): void {
    this.pspCalls++;
    this.pspCallRate.mark();
  }

  pspError(): void {
    this.pspErrors++;
    this.pspErrorRate.mark();
  }

  paid(confirmLatencyMs: number): void {
    this.paidCount++;
    this.paidRate.mark();
    this.latencies.push(confirmLatencyMs);
    if (confirmLatencyMs <= this.slaMs) this.withinSla++;
  }

  failed(): void {
    this.failedCount++;
  }

  snapshot(extra: Record<string, unknown>) {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    return {
      ...extra,
      accepted: this.accepted,
      rejected429: this.rejected429,
      couponConflicts: this.couponConflicts,
      paid: this.paidCount,
      failed: this.failedCount,
      pending: this.accepted - this.paidCount - this.failedCount,
      paidPerSec: this.paidRate.perSec(),
      recommendationsServed: this.recommendationsServed,
      recommendationsShed: this.recommendationsShed,
      pspCalls: this.pspCalls,
      pspCallsPerSec: this.pspCallRate.perSec(),
      pspErrors: this.pspErrors,
      pspErrorsPerSec: this.pspErrorRate.perSec(),
      confirmLatencyMs: { p50: percentile(sorted, 50), p95: percentile(sorted, 95) },
      // share of accepted orders confirmed within SLA_S
      confirmedWithinSlaPct: this.accepted === 0 ? 0 : (this.withinSla / this.accepted) * 100,
    };
  }

  reset(): void {
    this.accepted = 0;
    this.rejected429 = 0;
    this.couponConflicts = 0;
    this.paidCount = 0;
    this.failedCount = 0;
    this.pspErrors = 0;
    this.pspCalls = 0;
    this.recommendationsServed = 0;
    this.recommendationsShed = 0;
    this.withinSla = 0;
    this.latencies = [];
    this.pspCallRate.clear();
    this.pspErrorRate.clear();
    this.paidRate.clear();
  }
}
