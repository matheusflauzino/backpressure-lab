import type { Config } from '../config';
import type { PaymentDeps } from '../domain/payments';
import type { PaymentQueue } from '../infra/queue';

export type Admission = { ok: true } | { ok: false; retryAfterS: number };

export interface ModeController {
  name: 'naive' | 'backpressure';
  /** Called by POST /orders before touching coupons or orders. */
  admit(): Admission;
  /** Optional features (recommendations) are shed while this is true. */
  degraded(): boolean;
  /** A new item was enqueued. */
  kick(): void;
  /** Payments currently being processed by the consumer. */
  inflight(): number;
  stop(): void;
}

export interface ModeDeps {
  cfg: Config;
  queue: PaymentQueue;
  paymentDeps: PaymentDeps;
}
