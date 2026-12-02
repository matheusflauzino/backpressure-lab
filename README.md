# backpressure-lab

PoC local, em TypeScript e 100% em memória, para **ver na prática** a diferença entre aceitar toda a carga e aplicar backpressure na criação de pedidos de um marketplace de comida.

A mesma aplicação sobe em dois modos (`naive` e `backpressure`), cada um com seu próprio PSP simulado, e um gerador de carga em modelo aberto bate nos dois com o mesmo cenário. O único código que muda entre os modos é o controle de carga.

> Decisão de arquitetura, escopo e requisitos: [`docs/adr/ADR-001 PoC de backpressure no endpoint de criação de pedidos.md`](docs/adr/ADR-001%20PoC%20de%20backpressure%20no%20endpoint%20de%20cria%C3%A7%C3%A3o%20de%20pedidos.md).
> Esta PoC é descartável: o objetivo é aprender e demonstrar, não produzir código de produção.

## O problema

Num pico de sexta às 20h com campanha de cupom, o marketplace recebe ~417 pedidos/s. Cada pedido reserva um cupom (uso único por cliente), autoriza o pagamento num PSP externo com limite contratual de **400 TPS** e notifica o restaurante.

O pico passa do limite do PSP, e os retries consomem a folga que sobraria. Sem controle acontece o ciclo clássico:

```
fila cresce → latência sobe → timeouts → retries → mais carga no PSP → PSP piora → ...
```

O cliente fica com um pedido "aceito" que nunca confirma.

A PoC roda tudo em **escala 1:10** (média de 5 req/s, pico de ~42 req/s, PSP de 40 TPS). A proporção entre carga e capacidade é a do caso real.

## Os dois modos

| | `naive` | `backpressure` |
| --- | --- | --- |
| **Entrada** (`POST /orders`) | Aceita tudo, sempre `202` | Estima a espera (`pendentes / DRAIN_TPS`); acima de `MAX_WAIT_S` responde `429` + `Retry-After` |
| **Consumidor** | Concorrência cresce com a fila (até `NAIVE_MAX_CONCURRENCY`) | Token bucket a `DRAIN_TPS` (80% do PSP) e concorrência fixa pequena |
| **Fila** | Ilimitada | Teto implícito: `DRAIN_TPS × MAX_WAIT_S` (320 itens) |
| Regras de cupom, retry (3 tentativas), PSP | iguais | iguais |

O `429` é decidido **antes** de reservar o cupom, então um pedido recusado não consome cupom.

## Como rodar

### Docker Compose (recomendado)

```bash
docker compose up --build -d
```

Sobe dois serviços, cada um limitado a 1 CPU para a comparação ser justa:

| Serviço | Modo | URL |
| --- | --- | --- |
| `app-naive` | `naive` | http://localhost:3001 |
| `app-bp` | `backpressure` | http://localhost:3002 |

Dashboards ao vivo (abra lado a lado): http://localhost:3001/dashboard e http://localhost:3002/dashboard.

Gerador de carga (serviço `loadtest`, só sobe quando chamado):

```bash
docker compose run --rm loadtest --scenario=stress --target=naive
docker compose run --rm loadtest --scenario=stress --target=bp
docker compose run --rm loadtest --scenario=stress --compare   # tabela lado a lado
```

### Sem Docker (Node 22+)

```bash
npm install
npm run start:naive     # :3001
npm run start:bp        # :3002   (em outro terminal)
npm run load -- --scenario=stress --compare
```

### Testes e tipos

```bash
npm test            # vitest: domínio, PSP simulado, pagamento, rotas
npm run typecheck   # tsc --noEmit
```

## Cenários de carga

O gerador (`load/`) usa **modelo aberto**: as requisições saem na taxa do cenário mesmo que o servidor esteja lento. Num modelo fechado o servidor lento reduziria a própria carga e esconderia o problema.

| Cenário | Perfil | O que mostra |
| --- | --- | --- |
| `peak` | 5 req/s por 20 s, rampa até 42 req/s em 10 s, sustenta 60 s, volta a 5 req/s por 30 s | O pico do caso real (417/s ÷ 10), só um pouco acima do PSP |
| `stress` | 5 req/s por 20 s, salta para 80 req/s (2× o PSP) por 60 s | A diferença principal: fila sem controle vs. contida |
| `burst` | 5 req/s, rajada de 150 req/s por 10 s, volta a 5 req/s | Disparo de push da campanha; quanto tempo a fila leva para esvaziar |
| `recovery` | 80 req/s por 30 s, depois 5 req/s por 90 s | Quanto tempo o sistema leva para voltar ao normal |

Flags do `load/run.ts`:

| Flag | Padrão | Efeito |
| --- | --- | --- |
| `--scenario=<nome>` | `stress` | `peak`, `stress`, `burst` ou `recovery` |
| `--target=naive\|bp` | `bp` | Qual instância atacar |
| `--compare` | | Reseta, roda o mesmo cenário nos dois alvos (em sequência, para não competirem por CPU) e imprime a tabela comparativa |
| `--drain=<s>` | `15` | Espera, depois da carga, para os pedidos em voo se resolverem (0 desliga) |
| `--no-reset` | | Não chama `POST /admin/reset` antes de rodar |
| `--respect-retry-after` | | Cliente bem-comportado: ao receber `429`, espera o `Retry-After` (+ jitter de até 20%) e tenta de novo, até 3 vezes |
| `--recs=<n>` | `0.5` | Requisições a `GET /recommendations` disparadas por pedido (tráfego opcional que deve ser degradado primeiro) |
| `--report=<arquivo>` | | Grava o resumo final em CSV (extensão `.csv`) ou markdown (qualquer outra). No Compose, `./reports` é montado no container |

URLs dos alvos: `NAIVE_URL` / `BP_URL` (padrão `http://localhost:3001` / `:3002`; no Compose já apontam para os serviços).

A cada segundo o script imprime: taxa enviada, 202, 429, erros, p95 do `POST`, e (de `/metrics`) fila, idade da mensagem mais antiga, pagos/s e erros do PSP/s. No fim, um resumo com totais e o % de pedidos aceitos confirmados dentro do `SLA_S`.

## Resultado de exemplo (`stress`)

Uma execução real em laptop (WSL2, Node 24, apps rodando fora do Docker). Os números absolutos dependem da máquina; o que vale é o formato das curvas.

| Métrica | `naive` | `backpressure` |
| --- | --- | --- |
| Pedidos enviados | 4900 | 4899 |
| `202` aceitos | 4900 | 2338 |
| `429` devolvidos pela API | 0 | 2561 |
| Fila (pico) | 99 | 320 |
| Mensagem mais antiga (pico) | 5,1 s | 10,0 s |
| Pagos | 2046 | 2338 |
| Pagamento falhou | **2854** | 0 |
| Chamadas ao PSP | 13487 | 2338 |
| Erros do PSP (429 + timeout) | **11441** | 0 |
| Pagos/s no pico de carga | cai de ~40 para ~20 | constante em 32 |
| Confirmação p50 / p95 | 2,9 s / 4,2 s | 10,0 s / 10,1 s |
| % dos aceitos confirmados em ≤ 15 s | **41,8** | **100,0** |

Como ler:

- **`naive`** aceita tudo, mas depois de aceitar não consegue cumprir: 58% dos pedidos "aceitos" terminam em falha ou estouram o SLA, gastando ~5,8× mais chamadas ao PSP. A vazão de pagamentos *cai* conforme o PSP degrada. O cliente recebeu `202` e não tem pedido.
- **`backpressure`** recusa cedo (`429` + `Retry-After`) o que não consegue atender, e entrega rápido e de forma previsível o que aceitou. A fila fica estável no teto, o PSP não passa de ~32 TPS e não há erro nem retry.
- A latência de confirmação do `backpressure` (~10 s) é o preço de ter uma fila cheia até o teto de espera; o ponto é ela ser **limitada e previsível** (`MAX_WAIT_S`), e não crescer sem parar.

### Divergência em relação às hipóteses do ADR

O ADR previa que no `naive` "a fila cresce sem parar". Na prática ela cresce, mas **se limita sozinha**: quando o PSP degrada, os pagamentos passam a falhar (3 tentativas e `PAYMENT_FAILED`) e saem da fila. A fila não explode, o dano migra para pedidos perdidos, retries em cascata e vazão menor. O modelo do PSP também precisou de um ajuste em relação ao primeiro desenho: uma chamada rejeitada (`429`) ocupa capacidade do PSP durante o round trip. Sem isso o PSP nunca degradava e o `naive` parecia saudável.

## Arquitetura

Cinco componentes no mesmo processo Node, sem rede entre eles.

```
POST /orders
   │
   ▼
┌─────────────┐  naive: aceita tudo
│ API (Fastify)│  backpressure: espera estimada > MAX_WAIT_S → 429 + Retry-After
└──────┬──────┘
       │ reserva cupom + grava PENDING_PAYMENT + enfileira → 202
       ▼
┌─────────────┐
│ Fila (mem.) │  expõe tamanho e idade da mensagem mais antiga
└──────┬──────┘
       │
       ▼
┌──────────────────────────────┐   naive: concorrência cresce com a fila
│ Consumidor                   │   backpressure: token bucket + concorrência fixa
│ (até 3 tentativas imediatas) │
└──────┬───────────────────────┘
       ▼
┌─────────────┐   >PSP_TPS na janela de 1 s → 429
│ PSP simulado│   inflight > capacidade → latência cresce → timeout → retry
└──────┬──────┘
       ▼
 PAID → notifica restaurante (idempotente)
 falha → PAYMENT_FAILED + libera cupom
```

### Estrutura

```
src/
  server.ts, app.ts, config.ts, context.ts, clock.ts
  domain/
    coupons.ts       reserva atômica, uso único por cliente, TTL, libera em falha
    orders.ts        PENDING_PAYMENT → PAID | PAYMENT_FAILED (transição única)
    payments.ts      retry + transições; compartilhado pelos dois modos
  infra/
    queue.ts         fila em memória com idade da mensagem mais antiga
    psp-sim.ts       PSP simulado (TPS, latência, degradação, idempotência)
    token-bucket.ts  ritmo do consumidor no modo backpressure
    notifier.ts      notificador fake, idempotente
    metrics.ts       contadores, taxas e percentis
  modes/
    naive.ts         aceita tudo, consumidor escala com a fila
    backpressure.ts  admission control + consumidor com ritmo fixo
  routes/            orders, admin (health/metrics/reset), dashboard
load/                run.ts (executor em modelo aberto), scenarios.ts
test/                domínio, PSP, pagamento e rotas
```

### Modelo do PSP simulado

- Mais de `PSP_TPS` chamadas aceitas na mesma janela de 1 s → `429` (a rejeição custa um round trip e ocupa capacidade).
- Capacidade = `PSP_TPS × latência base`. Acima disso, a latência cresce proporcionalmente a `inflight / capacidade`. É isso que dispara timeouts e retries.
- Idempotente pela chave (`orderId`): uma cobrança que terminou depois que o cliente desistiu é reaproveitada no retry.

## API

| Endpoint | Para que serve | Respostas |
| --- | --- | --- |
| `POST /orders` | Reserva cupom, grava `PENDING_PAYMENT`, enfileira o pagamento | `202` com `orderId`; `400` corpo inválido; `409` cupom já usado pelo cliente; `429` + `Retry-After` (só em `backpressure`) |
| `GET /orders/:id` | Status e tempos do pedido | `200` com `status`, `createdAt`, `paidAt`; `404` |
| `GET /metrics` | Foto das métricas (JSON) | `200` |
| `GET /dashboard` | Página HTML com polling de `/metrics` a cada 1 s | `200` |
| `POST /admin/reset` | Zera fila, pedidos, cupons, PSP e métricas | `204` |
| `GET /recommendations` | Endpoint opcional, o primeiro a ser degradado (load shedding) | `200`; `503` + `Retry-After` quando o modo `backpressure` está sob pressão |
| `GET /health` | Liveness | `200` |

Corpo do `POST /orders`:

```json
{
  "customerId": "c1",
  "storeId": "s1",
  "items": [{ "id": "burger", "qty": 1 }],
  "couponId": "FRIDAY20"
}
```

`couponId` é opcional. O `orderId` é gerado no servidor e usado como idempotency key no PSP.

`GET /metrics` devolve, entre outros: `queueLength`, `oldestAgeMs`, `accepted`, `rejected429`, `paid`, `failed`, `pending`, `paidPerSec`, `pspCallsPerSec`, `pspErrors`, `pspErrorsPerSec`, `confirmLatencyMs.{p50,p95}` e `confirmedWithinSlaPct`.

## Configuração

Variáveis de ambiente, todas com padrão para a escala 1:10:

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `MODE` | `naive` | `naive` ou `backpressure` |
| `PORT` | `3000` | Porta HTTP |
| `PSP_TPS` | `40` | Limite contratual do PSP simulado |
| `PSP_BASE_LATENCY_MS` | `50` | Latência do PSP sem sobrecarga |
| `PSP_TIMEOUT_MS` | `1000` | Quanto o worker espera pelo PSP |
| `PSP_DECLINE_RATE` | `0` | Fração de cobranças recusadas pelo PSP (0 a 1) |
| `PAYMENT_MAX_ATTEMPTS` | `3` | Tentativas por pagamento, iguais nos dois modos |
| `DRAIN_TPS` | `32` | Ritmo do consumidor em `backpressure` (80% do PSP) |
| `MAX_WAIT_S` | `10` | Espera estimada acima da qual a API recusa com `429` |
| `SHED_RATIO` | `0.5` | Fração do teto de espera (`MAX_WAIT_S`) a partir da qual `/recommendations` passa a dar `503` |
| `NAIVE_MAX_CONCURRENCY` | `500` | Teto de concorrência do consumidor ingênuo |
| `BP_MAX_CONCURRENCY` | `3` | Concorrência fixa do consumidor em `backpressure` |
| `SLA_S` | `15` | Pedido confirmado dentro desse prazo conta como "no prazo" |
| `COUPON_TTL_S` | `120` | Reserva de cupom expira se o pagamento não fecha |
| `LOG_REQUESTS` | `0` | `1` liga o log por requisição (deixe desligado durante a carga) |

Para experimentar, mude `DRAIN_TPS` e `MAX_WAIT_S` no `docker-compose.yml` (serviço `app-bp`) e rode o `stress` de novo.

## Limitações

- O PSP simulado é um modelo: reproduz a retroalimentação positiva, não a rede, o ruído nem os modos de falha reais.
- O event loop do Node é single-thread e pode saturar antes do PSP simulado. Mitigação: handlers mínimos, log por requisição desligado e escala 1:10. Feche aplicações pesadas ao medir: gerador de carga e apps dividem o mesmo host.
- Tudo em memória: sem durabilidade nem concorrência entre processos, então a reserva de cupom é trivialmente atômica. Em produção isso pede escrita condicional (por exemplo, DynamoDB).
- Os números absolutos não valem para produção.
- O relógio de parede pode andar para trás (visto no WSL2). Por isso o código usa um relógio monotônico (`src/clock.ts`) em vez de `Date.now()`.

## Load shedding e clientes que respeitam `Retry-After`

**`GET /recommendations`** é o endpoint opcional que se sacrifica primeiro. No modo `backpressure` ele responde `503` quando a espera estimada passa de `SHED_RATIO × MAX_WAIT_S` (50% do teto por padrão), ou seja, **antes** de qualquer `POST /orders` ser recusado com `429`. No `naive` nada é degradado. No `stress`, o `backpressure` devolveu `503` em ~2270 de ~2450 chamadas a `/recommendations`, enquanto continuava aceitando ~32 pedidos/s.

**`--respect-retry-after`** mostra o custo de ser um bom cidadão num modelo aberto: o cliente que obedece o `Retry-After` reenvia o pedido, então a API vê *mais* requisições, não menos. No `stress` com `bp` (mesma carga, `--respect-retry-after`):

| | sem a flag | com a flag |
| --- | --- | --- |
| `202` aceitos | 2340 | 2551 |
| `429` vistos pela API | 2560 | 11705 |
| Retries dos clientes | n/a | 9357 |
| Desistências após 3 retries | n/a | 2348 |
| Fila / mensagem mais antiga (pico) | 320 / 10,0 s | 320 / 10,0 s |
| Erros do PSP | 0 | 0 |

O backpressure protege o PSP e a fila igualmente nos dois casos; o que muda é que parte dos pedidos recusados acaba entrando quando a fila abre espaço (+211 aceitos), ao custo de ~4,5× mais tráfego de `429`. Um `429` barato de servir é o que torna isso aceitável.

## Relatório

`--report=reports/stress.md` (ou `.csv`) grava a tabela comparativa final, com cenário, data, alvos e parâmetros do cliente. A pasta `reports/` está no `.gitignore`.

## Próximos passos

1. Trocar a fila em memória por SQS no LocalStack e usar `maxConcurrency` no consumidor.
2. Mover o token bucket para Redis, para valer com várias réplicas da API.
3. Exportar métricas para Prometheus e Grafana e alarmar pela idade da mensagem mais antiga.
4. Levar a mesma lógica para o caso de Pix (rajadas no SPI).
