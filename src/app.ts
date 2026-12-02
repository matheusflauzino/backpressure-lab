import Fastify from 'fastify';
import type { Config } from './config';
import { createContext, type Ctx } from './context';
import { adminRoutes } from './routes/admin';
import { dashboardRoutes } from './routes/dashboard';
import { ordersRoutes } from './routes/orders';

export function buildApp(cfg: Config) {
  const ctx: Ctx = createContext(cfg);
  const app = Fastify({ logger: cfg.logRequests });
  ordersRoutes(app, ctx);
  adminRoutes(app, ctx);
  dashboardRoutes(app);
  app.addHook('onClose', async () => ctx.mode.stop());
  return { app, ctx };
}
