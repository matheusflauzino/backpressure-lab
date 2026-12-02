import type { Coupons } from './coupons';
import type { Orders } from './orders';
import type { Notifier } from '../infra/notifier';
import type { Metrics } from '../infra/metrics';
import type { Psp } from '../infra/psp-sim';
import { PspError } from '../infra/psp-sim';

export interface PaymentDeps {
  orders: Orders;
  coupons: Coupons;
  notifier: Notifier;
  metrics: Metrics;
  psp: Psp;
  timeoutMs: number;
  maxAttempts: number;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new PspError('timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Shared by both modes: same retry policy, same state transitions.
 * Up to maxAttempts immediate attempts; PSP 429/timeouts are retried, a
 * decline is final. Never throws.
 */
export async function processPayment(deps: PaymentDeps, orderId: string): Promise<void> {
  const { orders, coupons, notifier, metrics, psp } = deps;
  let approved = false;

  for (let attempt = 1; attempt <= deps.maxAttempts; attempt++) {
    try {
      const res = await withTimeout(psp.charge(orderId), deps.timeoutMs);
      approved = res.approved;
      break; // approved or declined: no retry
    } catch (err) {
      if (err instanceof PspError) metrics.pspError();
      // retry immediately
    }
  }

  const order = orders.get(orderId);
  if (!order) return; // state was reset while in flight

  if (approved) {
    const paid = orders.markPaid(orderId);
    if (!paid) return;
    if (paid.couponId) coupons.confirm(paid.couponId, paid.customerId, paid.id);
    metrics.paid(paid.paidAt! - paid.createdAt);
    notifier.notify(paid.id, paid.storeId);
  } else {
    const failed = orders.markFailed(orderId);
    if (!failed) return;
    if (failed.couponId) coupons.release(failed.couponId, failed.customerId, failed.id);
    metrics.failed();
  }
}
