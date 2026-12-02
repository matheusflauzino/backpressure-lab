import type { Config } from './config';
import { Coupons } from './domain/coupons';
import { Orders } from './domain/orders';
import type { PaymentDeps } from './domain/payments';
import { Metrics } from './infra/metrics';
import { Notifier } from './infra/notifier';
import { PspSim } from './infra/psp-sim';
import { PaymentQueue } from './infra/queue';
import { createBackpressureMode } from './modes/backpressure';
import { createNaiveMode } from './modes/naive';
import type { ModeController } from './modes/types';

export interface Ctx {
  cfg: Config;
  queue: PaymentQueue;
  orders: Orders;
  coupons: Coupons;
  notifier: Notifier;
  metrics: Metrics;
  psp: PspSim;
  mode: ModeController;
  paymentDeps: PaymentDeps;
}

export function createContext(cfg: Config): Ctx {
  const metrics = new Metrics(cfg.slaS * 1000);
  const psp = new PspSim({
    tps: cfg.pspTps,
    baseLatencyMs: cfg.pspBaseLatencyMs,
    declineRate: cfg.pspDeclineRate,
    onCall: () => metrics.pspCall(),
  });
  const orders = new Orders();
  const coupons = new Coupons(cfg.couponTtlS * 1000);
  const notifier = new Notifier();
  const queue = new PaymentQueue();
  const paymentDeps: PaymentDeps = {
    orders,
    coupons,
    notifier,
    metrics,
    psp,
    timeoutMs: cfg.pspTimeoutMs,
    maxAttempts: cfg.paymentMaxAttempts,
  };
  // The only thing that differs between modes lives behind ModeController.
  const mode =
    cfg.mode === 'backpressure'
      ? createBackpressureMode({ cfg, queue, paymentDeps })
      : createNaiveMode({ cfg, queue, paymentDeps });
  return { cfg, queue, orders, coupons, notifier, metrics, psp, mode, paymentDeps };
}

export function resetContext(ctx: Ctx): void {
  ctx.queue.clear();
  ctx.orders.clear();
  ctx.coupons.clear();
  ctx.notifier.clear();
  ctx.metrics.reset();
  ctx.psp.reset();
}
