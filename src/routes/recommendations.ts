import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context';

/**
 * Optional endpoint, the first thing to be degraded (load shedding): while the
 * mode reports it is under pressure it answers 503, long before POST /orders
 * starts answering 429. In naive mode nothing is ever shed.
 */
export function recommendationsRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.get('/recommendations', async (_req, reply) => {
    if (ctx.mode.degraded()) {
      ctx.metrics.recommendationsShed++;
      return reply.code(503).header('Retry-After', '1').send({ error: 'degraded' });
    }
    ctx.metrics.recommendationsServed++;
    return { items: [{ id: 'burger', score: 0.9 }, { id: 'fries', score: 0.7 }] };
  });
}
