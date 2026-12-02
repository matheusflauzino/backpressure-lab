import { processPayment } from '../domain/payments';
import { TokenBucket } from '../infra/token-bucket';
import type { ModeController, ModeDeps } from './types';

/**
 * Admission control by estimated wait + a consumer paced by a token bucket
 * (DRAIN_TPS, 80% of the PSP limit) with a small fixed concurrency.
 */
export function createBackpressureMode({ cfg, queue, paymentDeps }: ModeDeps): ModeController {
  let inflight = 0;
  const bucket = new TokenBucket(cfg.drainTps, Math.max(1, Math.ceil(cfg.drainTps / 16)));

  const pump = () => {
    while (inflight < cfg.bpMaxConcurrency && queue.length > 0 && bucket.tryTake()) {
      const item = queue.shift();
      if (!item) return;
      inflight++;
      void processPayment(paymentDeps, item.orderId).finally(() => {
        inflight--;
        pump();
      });
    }
  };

  // Tokens refill with time, so poll even when no new order arrives.
  const timer = setInterval(pump, 5);
  timer.unref();

  return {
    name: 'backpressure',
    admit: () => {
      const pending = queue.length + inflight;
      const estWaitS = pending / cfg.drainTps;
      if (estWaitS > cfg.maxWaitS) {
        return { ok: false, retryAfterS: Math.max(1, Math.ceil(estWaitS - cfg.maxWaitS) + 1) };
      }
      return { ok: true };
    },
    // Shed optional work well before refusing orders: at SHED_RATIO of the wait ceiling.
    degraded: () => (queue.length + inflight) / cfg.drainTps > cfg.maxWaitS * cfg.shedRatio,
    kick: pump,
    inflight: () => inflight,
    stop: () => clearInterval(timer),
  };
}
