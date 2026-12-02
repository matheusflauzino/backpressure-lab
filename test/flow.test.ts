import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { processPayment } from '../src/domain/payments';
import { PspError, PspSim, type Psp } from '../src/infra/psp-sim';

const body = (over: object = {}) => ({
  customerId: 'u1',
  storeId: 's1',
  items: [{ id: 'burger', qty: 1 }],
  couponId: 'FRIDAY20',
  ...over,
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('PspSim', () => {
  it('returns 429 above the per-second limit and is idempotent by key', async () => {
    const psp = new PspSim({ tps: 3, baseLatencyMs: 5, declineRate: 0 });
    const results = await Promise.allSettled(['a', 'b', 'c', 'd', 'e'].map((k) => psp.charge(k)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(2);
    expect(rejected[0]!.reason).toBeInstanceOf(PspError);
    // replay of an already served key does not count against the window
    await expect(psp.charge('a')).resolves.toEqual({ approved: true });
  });
  it('slows down when inflight exceeds capacity', async () => {
    const psp = new PspSim({ tps: 1000, baseLatencyMs: 20, declineRate: 0 }); // capacity 20
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 100 }, (_, i) => psp.charge(`k${i}`)));
    expect(Date.now() - t0).toBeGreaterThan(60); // last calls see ~5x latency
  });
});

describe('processPayment', () => {
  const setup = (psp: Psp) => {
    const { ctx } = buildApp(loadConfig({ MODE: 'naive' }));
    ctx.mode.stop();
    const deps = { ...ctx.paymentDeps, psp, timeoutMs: 50 };
    const order = ctx.orders.create({ customerId: 'u1', storeId: 's1', items: [{ id: 'i', qty: 1 }], couponId: 'C' });
    ctx.coupons.reserve('C', 'u1', order.id);
    return { ctx, deps, order };
  };

  it('marks PAID and notifies once on approval', async () => {
    const { ctx, deps, order } = setup({ charge: async () => ({ approved: true }) });
    await processPayment(deps, order.id);
    expect(ctx.orders.get(order.id)?.status).toBe('PAID');
    expect(ctx.notifier.count).toBe(1);
  });

  it('retries PSP errors and succeeds on the last attempt', async () => {
    let calls = 0;
    const { ctx, deps, order } = setup({
      charge: async () => {
        if (++calls < 3) throw new PspError('rate_limited');
        return { approved: true };
      },
    });
    await processPayment(deps, order.id);
    expect(calls).toBe(3);
    expect(ctx.orders.get(order.id)?.status).toBe('PAID');
    expect(ctx.metrics.pspErrors).toBe(2);
  });

  it('fails after max attempts (timeouts) and releases the coupon, without notifying', async () => {
    let calls = 0;
    const { ctx, deps, order } = setup({
      charge: () => {
        calls++;
        return new Promise(() => {}); // never answers -> client timeout
      },
    });
    await processPayment(deps, order.id);
    expect(calls).toBe(3);
    expect(ctx.orders.get(order.id)?.status).toBe('PAYMENT_FAILED');
    expect(ctx.notifier.count).toBe(0);
    expect(ctx.coupons.reserve('C', 'u1', 'again')).toBe(true);
  });
});

describe('POST /orders', () => {
  const apps: Array<{ close: () => Promise<unknown> }> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((a) => a.close()));
  });
  const make = (env: Record<string, string>) => {
    const built = buildApp(loadConfig(env));
    apps.push(built.app);
    return built;
  };

  it('validates the body', async () => {
    const { app } = make({ MODE: 'naive' });
    const res = await app.inject({ method: 'POST', url: '/orders', payload: { customerId: 'u' } });
    expect(res.statusCode).toBe(400);
  });

  it('202 then confirms; repeated coupon use by the same customer is 409', async () => {
    const { app } = make({ MODE: 'naive', PSP_BASE_LATENCY_MS: '5' });
    const r1 = await app.inject({ method: 'POST', url: '/orders', payload: body() });
    expect(r1.statusCode).toBe(202);
    const { orderId } = r1.json();
    const r2 = await app.inject({ method: 'POST', url: '/orders', payload: body() });
    expect(r2.statusCode).toBe(409);
    await wait(150);
    const get = await app.inject({ method: 'GET', url: `/orders/${orderId}` });
    expect(get.json().status).toBe('PAID');
    expect((await app.inject({ method: 'GET', url: '/orders/nope' })).statusCode).toBe(404);
  });

  it('naive mode never answers 429', async () => {
    const { app } = make({ MODE: 'naive', PSP_BASE_LATENCY_MS: '5' });
    for (let i = 0; i < 50; i++) {
      const r = await app.inject({ method: 'POST', url: '/orders', payload: body({ customerId: `u${i}` }) });
      expect(r.statusCode).toBe(202);
    }
  });

  it('backpressure mode refuses above the wait ceiling with Retry-After, without consuming the coupon', async () => {
    // ceiling = DRAIN_TPS * MAX_WAIT_S = 2 pending orders
    const { app, ctx } = make({ MODE: 'backpressure', DRAIN_TPS: '1', MAX_WAIT_S: '2', PSP_BASE_LATENCY_MS: '5' });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await app.inject({ method: 'POST', url: '/orders', payload: body({ customerId: `u${i}` }) });
      codes.push(r.statusCode);
      if (r.statusCode === 429) expect(Number(r.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    }
    expect(codes).toContain(429);
    expect(codes.filter((c) => c === 202).length).toBeLessThan(6);
    expect(ctx.metrics.rejected429).toBeGreaterThan(0);
    // refused orders never reached the coupon store nor the order store
    expect(ctx.coupons.size).toBe(ctx.metrics.accepted);
  });

  it('sheds /recommendations (503) before refusing orders in backpressure mode', async () => {
    // order ceiling: 1 * 4 = 4 pending; shedding starts above 50% of it (> 2 pending)
    const { app } = make({ MODE: 'backpressure', DRAIN_TPS: '1', MAX_WAIT_S: '4', PSP_BASE_LATENCY_MS: '500', PSP_TIMEOUT_MS: '2000' });
    expect((await app.inject({ method: 'GET', url: '/recommendations' })).statusCode).toBe(200);
    for (let i = 0; i < 3; i++) {
      const r = await app.inject({ method: 'POST', url: '/orders', payload: body({ customerId: `u${i}` }) });
      expect(r.statusCode).toBe(202);
    }
    expect((await app.inject({ method: 'GET', url: '/recommendations' })).statusCode).toBe(503);
    const r4 = await app.inject({ method: 'POST', url: '/orders', payload: body({ customerId: 'u3' }) });
    expect(r4.statusCode).toBe(202); // orders still accepted while recommendations are already shed
  });

  it('naive mode never sheds /recommendations', async () => {
    const { app } = make({ MODE: 'naive', PSP_BASE_LATENCY_MS: '500' });
    for (let i = 0; i < 30; i++) await app.inject({ method: 'POST', url: '/orders', payload: body({ customerId: `u${i}` }) });
    expect((await app.inject({ method: 'GET', url: '/recommendations' })).statusCode).toBe(200);
  });

  it('reset clears state', async () => {
    const { app, ctx } = make({ MODE: 'naive', PSP_BASE_LATENCY_MS: '5' });
    await app.inject({ method: 'POST', url: '/orders', payload: body() });
    expect((await app.inject({ method: 'POST', url: '/admin/reset' })).statusCode).toBe(204);
    expect(ctx.orders.size).toBe(0);
    expect(ctx.metrics.accepted).toBe(0);
    const m = (await app.inject({ method: 'GET', url: '/metrics' })).json();
    expect(m.queueLength).toBe(0);
  });
});
