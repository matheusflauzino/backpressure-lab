import { processPayment } from '../domain/payments';
import type { ModeController, ModeDeps } from './types';

/** Accepts everything; the consumer scales its concurrency with the queue. */
export function createNaiveMode({ cfg, queue, paymentDeps }: ModeDeps): ModeController {
  let inflight = 0;

  const pump = () => {
    const target = Math.min(cfg.naiveMaxConcurrency, 4 + queue.length);
    while (inflight < target) {
      const item = queue.shift();
      if (!item) return;
      inflight++;
      void processPayment(paymentDeps, item.orderId).finally(() => {
        inflight--;
        pump();
      });
    }
  };

  return {
    name: 'naive',
    admit: () => ({ ok: true }),
    degraded: () => false, // no control: never sheds anything
    kick: pump,
    inflight: () => inflight,
    stop: () => {},
  };
}
