import { buildApp } from './app';
import { loadConfig } from './config';

const cfg = loadConfig();
const { app } = buildApp(cfg);

app
  .listen({ port: cfg.port, host: '0.0.0.0' })
  .then(() => console.log(`[${cfg.mode}] listening on :${cfg.port} (PSP ${cfg.pspTps} TPS, drain ${cfg.drainTps} TPS, max wait ${cfg.maxWaitS}s)`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
