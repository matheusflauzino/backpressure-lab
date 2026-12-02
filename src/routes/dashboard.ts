import type { FastifyInstance } from 'fastify';

const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>backpressure dashboard</title>
<style>
  body{font:14px system-ui,sans-serif;margin:16px;background:#111;color:#eee}
  h1{font-size:16px;margin:0 0 12px} .mode{padding:2px 8px;border-radius:4px;background:#345}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:12px 0}
  .card{background:#1c1c1c;border:1px solid #333;border-radius:6px;padding:8px}
  .card b{display:block;font-size:22px} .card span{color:#999;font-size:12px}
  canvas{width:100%;height:160px;background:#1c1c1c;border:1px solid #333;border-radius:6px}
</style></head><body>
<h1>Backpressure PoC <span class="mode" id="mode">...</span></h1>
<div class="grid" id="grid"></div>
<canvas id="chart" width="900" height="160"></canvas>
<div style="color:#999;font-size:12px">queue (blue) and oldest message age in s (orange), last 120 s</div>
<script>
const fields=[['queueLength','queue'],['oldestAgeMs','oldest msg (ms)'],['consumerInflight','consumer inflight'],['pspInflight','PSP inflight'],
['accepted','accepted'],['rejected429','429 (API)'],['couponConflicts','409'],['paid','paid'],['failed','failed'],['pending','pending'],
['paidPerSec','paid/s'],['pspCallsPerSec','PSP calls/s'],['pspErrors','PSP errors'],['pspErrorsPerSec','PSP errors/s'],
['p50','confirm p50 (ms)'],['p95','confirm p95 (ms)'],['confirmedWithinSlaPct','% within SLA']];
const grid=document.getElementById('grid');
const cells={};
for(const [k,l] of fields){const d=document.createElement('div');d.className='card';d.innerHTML='<b>-</b><span>'+l+'</span>';grid.appendChild(d);cells[k]=d.firstChild;}
const q=[],a=[];
function draw(){const c=document.getElementById('chart'),x=c.getContext('2d');x.clearRect(0,0,c.width,c.height);
 const line=(arr,col)=>{const m=Math.max(10,...arr);x.strokeStyle=col;x.beginPath();arr.forEach((v,i)=>{const px=i/119*c.width,py=c.height-(v/m)*(c.height-8)-4;i?x.lineTo(px,py):x.moveTo(px,py)});x.stroke();x.fillStyle=col;x.fillText('max '+Math.round(m),4,col==='#4af'?12:24)};
 line(q,'#4af');line(a,'#fa4');}
async function tick(){try{const m=await (await fetch('/metrics')).json();
 document.getElementById('mode').textContent=m.mode;
 m.p50=m.confirmLatencyMs.p50;m.p95=m.confirmLatencyMs.p95;
 for(const [k] of fields){const v=m[k];cells[k].textContent=typeof v==='number'?(Number.isInteger(v)?v:v.toFixed(1)):v}
 q.push(m.queueLength);a.push(m.oldestAgeMs/1000);if(q.length>120){q.shift();a.shift()}draw();}catch(e){}}
setInterval(tick,1000);tick();
</script></body></html>`;

export function dashboardRoutes(app: FastifyInstance): void {
  app.get('/dashboard', async (_req, reply) => reply.type('text/html; charset=utf-8').send(html));
}
