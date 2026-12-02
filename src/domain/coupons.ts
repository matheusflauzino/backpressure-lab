import { nowMs } from '../clock';
interface Reservation {
  orderId: string;
  expiresAt: number; // Infinity once the payment is confirmed
}

/**
 * Single-use coupon per customer. In-memory and single-threaded, so reserve()
 * is trivially atomic (check + set with no await in between). In production
 * this would need a conditional write (e.g. DynamoDB).
 */
export class Coupons {
  private reservations = new Map<string, Reservation>();

  constructor(
    private ttlMs: number,
    private now: () => number = nowMs,
  ) {}

  private key(couponId: string, customerId: string): string {
    return `${couponId}\u0000${customerId}`;
  }

  /** Returns false if this customer already holds (or used) this coupon. */
  reserve(couponId: string, customerId: string, orderId: string): boolean {
    const k = this.key(couponId, customerId);
    const current = this.reservations.get(k);
    if (current && current.expiresAt > this.now()) return false;
    this.reservations.set(k, { orderId, expiresAt: this.now() + this.ttlMs });
    return true;
  }

  /** Payment confirmed: the reservation becomes permanent. */
  confirm(couponId: string, customerId: string, orderId: string): void {
    const r = this.reservations.get(this.key(couponId, customerId));
    if (r && r.orderId === orderId) r.expiresAt = Infinity;
  }

  /** Payment failed: give the coupon back (only if this order still owns it). */
  release(couponId: string, customerId: string, orderId: string): void {
    const k = this.key(couponId, customerId);
    const r = this.reservations.get(k);
    if (r && r.orderId === orderId) this.reservations.delete(k);
  }

  get size(): number {
    return this.reservations.size;
  }

  clear(): void {
    this.reservations.clear();
  }
}
