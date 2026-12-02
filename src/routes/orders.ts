import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context';
import type { OrderItem } from '../domain/orders';

interface Body {
  customerId?: unknown;
  storeId?: unknown;
  items?: unknown;
  couponId?: unknown;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function parseItems(v: unknown): OrderItem[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const out: OrderItem[] = [];
  for (const it of v) {
    if (!it || typeof it !== 'object') return null;
    const { id, qty } = it as { id?: unknown; qty?: unknown };
    if (!isStr(id) || typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1) return null;
    out.push({ id, qty });
  }
  return out;
}

export function ordersRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/orders', async (req, reply) => {
    const body = (req.body ?? {}) as Body;
    const items = parseItems(body.items);
    if (!isStr(body.customerId) || !isStr(body.storeId) || !items) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    if (body.couponId !== undefined && !isStr(body.couponId)) {
      return reply.code(400).send({ error: 'invalid_body' });
    }

    // 1. Admission control (backpressure mode only) BEFORE reserving the coupon,
    //    so a refused order never consumes one.
    const admission = ctx.mode.admit();
    if (!admission.ok) {
      ctx.metrics.rejected429++;
      return reply
        .code(429)
        .header('Retry-After', String(admission.retryAfterS))
        .send({ error: 'overloaded', retryAfterS: admission.retryAfterS });
    }

    // 2. Reserve coupon (check + set, no await in between) and store the order.
    const order = ctx.orders.create({
      customerId: body.customerId,
      storeId: body.storeId,
      items,
      ...(body.couponId ? { couponId: body.couponId } : {}),
    });
    if (order.couponId && !ctx.coupons.reserve(order.couponId, order.customerId, order.id)) {
      ctx.orders.markFailed(order.id);
      ctx.metrics.couponConflicts++;
      return reply.code(409).send({ error: 'coupon_already_used' });
    }

    // 3. Enqueue the payment and answer right away.
    ctx.metrics.accepted++;
    ctx.queue.push(order.id);
    ctx.mode.kick();
    return reply.code(202).send({ orderId: order.id });
  });

  app.get<{ Params: { id: string } }>('/orders/:id', async (req, reply) => {
    const o = ctx.orders.get(req.params.id);
    if (!o) return reply.code(404).send({ error: 'not_found' });
    return { id: o.id, status: o.status, createdAt: o.createdAt, paidAt: o.paidAt ?? null };
  });
}
