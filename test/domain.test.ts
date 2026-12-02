import { describe, expect, it } from 'vitest';
import { Coupons } from '../src/domain/coupons';
import { Orders } from '../src/domain/orders';
import { Notifier } from '../src/infra/notifier';
import { PaymentQueue } from '../src/infra/queue';
import { TokenBucket } from '../src/infra/token-bucket';

describe('Coupons', () => {
  it('allows one use per customer and rejects the repeat', () => {
    const c = new Coupons(60_000);
    expect(c.reserve('C1', 'u1', 'o1')).toBe(true);
    expect(c.reserve('C1', 'u1', 'o2')).toBe(false);
    expect(c.reserve('C1', 'u2', 'o3')).toBe(true);
  });
  it('releases the coupon when payment fails (only for the owner order)', () => {
    const c = new Coupons(60_000);
    c.reserve('C1', 'u1', 'o1');
    c.release('C1', 'u1', 'other');
    expect(c.reserve('C1', 'u1', 'o2')).toBe(false);
    c.release('C1', 'u1', 'o1');
    expect(c.reserve('C1', 'u1', 'o2')).toBe(true);
  });
  it('expires an unconfirmed reservation after the TTL, but not a confirmed one', () => {
    let now = 0;
    const c = new Coupons(1000, () => now);
    c.reserve('C1', 'u1', 'o1');
    c.reserve('C1', 'u2', 'o2');
    c.confirm('C1', 'u2', 'o2');
    now = 2000;
    expect(c.reserve('C1', 'u1', 'o3')).toBe(true);
    expect(c.reserve('C1', 'u2', 'o4')).toBe(false);
  });
});

describe('Orders', () => {
  const base = { customerId: 'u', storeId: 's', items: [{ id: 'i', qty: 1 }] };
  it('starts PENDING_PAYMENT and transitions once', () => {
    const o = new Orders();
    const order = o.create(base);
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(o.markPaid(order.id)?.status).toBe('PAID');
    expect(o.markFailed(order.id)).toBeUndefined();
    expect(o.markPaid(order.id)).toBeUndefined();
  });
});

describe('Notifier', () => {
  it('is idempotent per order', () => {
    const n = new Notifier();
    expect(n.notify('o1', 's')).toBe(true);
    expect(n.notify('o1', 's')).toBe(false);
    expect(n.count).toBe(1);
  });
});

describe('PaymentQueue', () => {
  it('is FIFO and reports oldest age', () => {
    let now = 0;
    const q = new PaymentQueue(() => now);
    q.push('a');
    now = 500;
    q.push('b');
    now = 1000;
    expect(q.length).toBe(2);
    expect(q.oldestAgeMs()).toBe(1000);
    expect(q.shift()?.orderId).toBe('a');
    expect(q.oldestAgeMs()).toBe(500);
    q.shift();
    expect(q.oldestAgeMs()).toBe(0);
  });
});

describe('TokenBucket', () => {
  it('limits the rate and refills with time', () => {
    let now = 0;
    const b = new TokenBucket(10, 2, () => now);
    expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(false);
    now = 100; // 10/s -> 1 token
    expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(false);
  });
});
