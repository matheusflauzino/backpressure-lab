import type { FastifyInstance } from 'fastify';
import { resetContext, type Ctx } from '../context';

export function adminRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.get('/health', async () => ({ status: 'ok', mode: ctx.cfg.mode }));

  app.get('/metrics', async () =>
    ctx.metrics.snapshot({
      mode: ctx.cfg.mode,
      queueLength: ctx.queue.length,
      oldestAgeMs: ctx.queue.oldestAgeMs(),
      consumerInflight: ctx.mode.inflight(),
      pspInflight: ctx.psp.inflight,
      notified: ctx.notifier.count,
      slaS: ctx.cfg.slaS,
    }),
  );

  app.post('/admin/reset', async (_req, reply) => {
    resetContext(ctx);
    return reply.code(204).send();
  });
}
