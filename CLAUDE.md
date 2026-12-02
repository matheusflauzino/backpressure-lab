# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Current state

F0–F6 of the ADR are implemented. `docs/adr/ADR-001 ...md` (Portuguese) is the source of truth for scope and requirements; `README.md` has the measured `stress` results and where they diverged from the ADR's hypotheses. Update the ADR/README if behavior changes.

## What this is

A throwaway, 100% in-memory PoC (Node 22 + TypeScript + Fastify, run with `tsx`) that shows the difference between accepting all load and applying backpressure on a single endpoint, `POST /orders`. Real-world case: food marketplace, 417 req/s peak vs. a 400 TPS PSP (payment provider) limit. The PoC is scaled 1:10 (≈42 req/s peak, simulated PSP at 40 TPS). Goal is learning/demo, not production code.

## Architecture (big picture)

- **One codebase, two modes, two instances.** The same image runs twice via Docker Compose: `app-naive` (`MODE=naive`, port 3001) and `app-bp` (`MODE=backpressure`, port 3002). Each has its own simulated PSP, queue and state so they can't contaminate each other. Each service is limited to 1 CPU for a fair comparison.
- **Only load control may differ between modes.** Domain rules (single-use-per-customer coupons), retry policy (3 attempts) and the PSP simulator must be identical. The only differences allowed: admission control on `POST /orders`, consumer pacing, and the wait ceiling. Don't add behavior to one mode's shared path.
- **Request flow:** validate → (backpressure mode only: estimated wait = pending / `DRAIN_TPS`; if > `MAX_WAIT_S`, return 429 + `Retry-After`) → reserve coupon → store order `PENDING_PAYMENT` → enqueue → `202 {orderId}`. Consumer calls the PSP (`orderId` is the idempotency key); success → `PAID` + fake restaurant notification (idempotent, only after `PAID`); failure → `PAYMENT_FAILED` + coupon released.
- **Admission control must run before coupon reservation**, so rejected orders never consume a coupon (RF-12).
- **Naive consumer** scales concurrency with queue length (cap `NAIVE_MAX_CONCURRENCY`). **Backpressure consumer** uses a token bucket at 80% of PSP TPS (32) with fixed max concurrency; queue ceiling is derived from the wait ceiling.
- **PSP simulator** is what reproduces the retry/timeout feedback loop: >`PSP_TPS` calls in a 1 s window → 429; in-flight calls above `PSP_TPS × base latency` → latency grows proportionally → timeouts → retries → more load.
- **Load generator** (`load/`) must use an **open model** (arrival rate independent of responses); a closed model would hide the problem. Scenarios: `peak`, `stress`, `burst`, `recovery`; a `compare` mode resets both targets, runs the same scenario on each, and prints a side-by-side table.

Layout: `src/{server,app,config,context,clock}.ts`, `src/domain/` (coupons, orders, payments), `src/infra/` (queue, psp-sim, token-bucket, notifier, metrics), `src/modes/{naive,backpressure}.ts`, `src/routes/`, `load/{run,scenarios}.ts`, `test/`. `context.ts` wires everything; the mode is the only thing chosen by `MODE`.

## Commands

```bash
npm install
npm test                                   # vitest run (all tests)
npx vitest run test/flow.test.ts -t "PspSim"   # single file / test name
npm run typecheck                          # tsc --noEmit (no linter configured)
npm run start:naive                        # :3001
npm run start:bp                           # :3002
npm run load -- --scenario=stress --compare   # also --target=naive|bp, --drain=<s>, --no-reset, --respect-retry-after, --recs=<n>, --report=reports/x.md|csv
docker compose up --build -d
docker compose run --rm loadtest --scenario=stress --compare   # profile "tools"
```

Dashboards: `/dashboard` on each app. `POST /admin/reset` clears state between runs. Tuning is via env vars (table in README / ADR §6).

## Conventions worth keeping

- Use `src/clock.ts` (`nowMs`, monotonic), never `Date.now()`: the WSL clock jumps backwards and corrupted the token bucket and message ages.
- Keep per-request logging off during load runs (the single-threaded event loop can saturate before the simulated PSP does).
- No runtime external dependencies (no DB, broker, Redis).
- If `stress` results differ from the ADR's hypotheses, adjust the PSP model/params and record why in the README rather than forcing the numbers (e.g. rejected PSP calls occupy capacity; the naive queue self-limits because payments fail out of it).
