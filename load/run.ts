import { rateAt, scenarios, totalDuration, type Scenario } from './scenarios';

// usage: tsx load/run.ts --scenario=stress --target=naive|bp [--compare] [--drain=15] [--no-reset]

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k as string, v ?? 'true'];
  }),
);

const urls: Record<string, string> = {
  naive: process.env.NAIVE_URL ?? 'http://localhost:3001',
  bp: process.env.BP_URL ?? 'http://localhost:3002',
};

const scenario: Scenario | undefined = scenarios[args.scenario ?? 'stress'];
if (!scenario) {
  console.error(`unknown scenario. options: ${Object.keys(scenarios).join(', ')}`);
  process.exit(1);
}
const compare = args.compare === 'true' || args.target === 'compare';
const drainS = Number(args.drain ?? 15);
const doReset = args['no-reset'] !== 'true';

interface Metrics {
  queueLength: number;
  oldestAgeMs: number;
  paidPerSec: number;
  pspErrorsPerSec: number;
  pspErrors: number;
  accepted: number;
  rejected429: number;
  paid: number;
  failed: number;
  pending: number;
  pspCalls: number;
  confirmLatencyMs: { p50: number; p95: number };
  confirmedWithinSlaPct: number;
  slaS: number;
}

async function getMetrics(base: string): Promise<Metrics | null> {
  try {
    const r = await fetch(`${base}/metrics`, { signal: AbortSignal.timeout(2000) });
    return (await r.json()) as Metrics;
  } catch {
    return null;
  }
}

const p95 = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)] as number;
};

interface Summary {
  target: string;
  sent: number;
  s202: number;
  s429: number;
  errors: number;
  postP95: number;
  m: Metrics | null;
  peakQueue: number;
  peakAgeS: number;
}

async function runOne(target: string): Promise<Summary> {
  const base = urls[target];
  if (!base) throw new Error(`unknown target ${target}`);
  if (doReset) await fetch(`${base}/admin/reset`, { method: 'POST' });

  console.log(`\n== ${scenario!.name} -> ${target} (${base}) :: ${scenario!.description}`);
  console.log('  t  rate  sent   202   429   err  postP95ms  queue  oldest_s  paid/s  pspErr/s');

  let sent = 0, s202 = 0, s429 = 0, errors = 0;
  let sec = { sent: 0, s202: 0, s429: 0, err: 0, lat: [] as number[] };
  const allLat: number[] = [];
  let peakQueue = 0, peakAgeS = 0;
  let seq = 0;
  const inflight = new Set<Promise<void>>();

  const fire = () => {
    const n = ++seq;
    sent++; sec.sent++;
    const t0 = performance.now();
    // unique customer per request: coupon conflicts are not what we measure here
    const body = JSON.stringify({
      customerId: `c${target}${n}`,
      storeId: `s${n % 20}`,
      items: [{ id: 'burger', qty: 1 }],
      couponId: 'FRIDAY20',
    });
    const p = fetch(`${base}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (r) => {
        await r.arrayBuffer();
        const ms = performance.now() - t0;
        sec.lat.push(ms); allLat.push(ms);
        if (r.status === 202) { s202++; sec.s202++; }
        else if (r.status === 429) { s429++; sec.s429++; }
        else { errors++; sec.err++; }
      })
      .catch(() => { errors++; sec.err++; })
      .finally(() => inflight.delete(p));
    inflight.add(p);
  };

  const total = totalDuration(scenario!);
  const start = performance.now();
  let acc = 0;
  let last = start;
  let nextReport = 1;

  // Open model: arrivals follow the clock, never the responses.
  while (true) {
    const now = performance.now();
    const t = (now - start) / 1000;
    if (t >= total) break;
    acc += rateAt(scenario!, t) * ((now - last) / 1000);
    last = now;
    while (acc >= 1) { fire(); acc -= 1; }

    if (t >= nextReport) {
      const m = await getMetrics(base);
      if (m) { peakQueue = Math.max(peakQueue, m.queueLength); peakAgeS = Math.max(peakAgeS, m.oldestAgeMs / 1000); }
      console.log(
        [
          String(nextReport).padStart(3), rateAt(scenario!, t).toFixed(0).padStart(5), String(sec.sent).padStart(5),
          String(sec.s202).padStart(5), String(sec.s429).padStart(5), String(sec.err).padStart(5),
          p95(sec.lat).toFixed(0).padStart(10),
          String(m?.queueLength ?? '?').padStart(6), (m ? (m.oldestAgeMs / 1000).toFixed(1) : '?').padStart(9),
          String(m?.paidPerSec ?? '?').padStart(7), String(m?.pspErrorsPerSec ?? '?').padStart(9),
        ].join(' '),
      );
      sec = { sent: 0, s202: 0, s429: 0, err: 0, lat: [] };
      nextReport++;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  await Promise.allSettled([...inflight]);

  if (drainS > 0) {
    console.log(`  -- load finished, waiting ${drainS}s for in-flight orders to settle`);
    for (let i = 0; i < drainS; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const m = await getMetrics(base);
      if (m) { peakQueue = Math.max(peakQueue, m.queueLength); peakAgeS = Math.max(peakAgeS, m.oldestAgeMs / 1000); }
      if (m && m.pending === 0) break;
    }
  }
  const m = await getMetrics(base);
  return { target, sent, s202, s429, errors, postP95: p95(allLat), m, peakQueue, peakAgeS };
}

function printTable(rows: Summary[]) {
  const fmt = (s: Summary): Record<string, string> => ({
    'sent': String(s.sent),
    '202 accepted': String(s.s202),
    '429 from API': String(s.s429),
    'client errors/timeouts': String(s.errors),
    'POST p95 (ms)': s.postP95.toFixed(0),
    'peak queue': String(s.peakQueue),
    'peak oldest msg (s)': s.peakAgeS.toFixed(1),
    'paid': String(s.m?.paid ?? '?'),
    'payment failed': String(s.m?.failed ?? '?'),
    'still pending': String(s.m?.pending ?? '?'),
    'PSP calls': String(s.m?.pspCalls ?? '?'),
    'PSP errors (429+timeout)': String(s.m?.pspErrors ?? '?'),
    'confirm p50/p95 (ms)': s.m ? `${s.m.confirmLatencyMs.p50.toFixed(0)}/${s.m.confirmLatencyMs.p95.toFixed(0)}` : '?',
    [`% accepted confirmed <= ${s.m?.slaS ?? 15}s`]: s.m ? s.m.confirmedWithinSlaPct.toFixed(1) : '?',
  });
  const cols = rows.map(fmt);
  const labels = Object.keys(cols[0] as Record<string, string>);
  const w0 = Math.max(...labels.map((l) => l.length));
  console.log(`\n== summary: ${scenario!.name}`);
  console.log(`${''.padEnd(w0)} | ${rows.map((r) => r.target.padStart(14)).join(' | ')}`);
  console.log(`${'-'.repeat(w0)}-+-${rows.map(() => '-'.repeat(14)).join('-+-')}`);
  // the SLA label embeds the number; look it up by position
  labels.forEach((l, i) => {
    const key = Object.keys(cols[0] as Record<string, string>)[i] as string;
    console.log(`${l.padEnd(w0)} | ${cols.map((c) => (c[key] ?? '?').padStart(14)).join(' | ')}`);
  });
}

const targets = compare ? ['naive', 'bp'] : [args.target ?? 'bp'];
const results: Summary[] = [];
// Sequential so the two apps never compete for the same host CPU.
for (const t of targets) results.push(await runOne(t));
printTable(results);
