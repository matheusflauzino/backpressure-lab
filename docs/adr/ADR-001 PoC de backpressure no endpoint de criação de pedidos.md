# ADR-001: PoC de backpressure no endpoint de criação de pedidos

Dec 1, 2026 · @Matheus Flauzino

## 1. Status e contexto

**Status:** proposto. Vamos construir uma PoC local, em TypeScript e 100% em memória, para ver na prática a diferença entre aceitar toda a carga e aplicar backpressure na criação de pedidos.

**Contexto.** Marketplace de comida com média de 3 mil pedidos/min e pico de 25 mil/min (cerca de 417 req/s) às 20h de sexta, com campanha de cupom. Cada pedido precisa reservar o cupom (uso único por cliente), autorizar o pagamento num PSP externo com limite contratual de 400 TPS e notificar o restaurante.

**Problema.** O pico (417/s) passa do limite do PSP (400 TPS), e os retries consomem a folga que sobraria. Sem controle, a fila cresce, a latência sobe, timeouts geram retries, os retries geram mais carga e o PSP piora. O cliente fica com um pedido "aceito" que não confirma.

**Por que simular.** Backpressure é difícil de entender só lendo. Queremos um ambiente local, determinístico e barato onde se vê a fila crescer sem controle de um lado e ser contida do outro, com a mesma carga e o mesmo código de negócio.

**Escala da PoC.** Tudo em escala 1:10 para rodar em qualquer laptop: média de 5 req/s, pico de \~42 req/s e PSP simulado de 40 TPS. A proporção entre carga e capacidade é a do caso real.

## 2. Decisão

Construir uma PoC com **um único código de negócio, rodando em dois modos**, e comparar os dois sob a mesma carga.

1. **Stack:** Node 22 + TypeScript + Fastify, executado com `tsx`. Fastify é leve, tem boa tipagem e dá menos cerimônia que Nest para uma PoC.
2. **Dois modos, duas instâncias:** a mesma imagem sobe duas vezes no Docker Compose, uma com `MODE=naive` (sem backpressure) e outra com `MODE=backpressure`. Cada instância tem seu próprio PSP simulado e seu próprio estado, então uma não contamina a outra.
3. **Tudo em memória:** fila (array com worker loop), cupons e pedidos (`Map`), notificador fake. Sem banco, sem broker.
4. **PSP simulado** com limite de TPS, latência base e degradação quando recebe mais concorrência do que aguenta. É isso que reproduz a retroalimentação positiva do caso real.
5. **Só o controle de carga muda entre os modos.** Mesmas regras de cupom, mesmo retry, mesmo PSP. A diferença observada é causada apenas por admission control, ritmo do consumidor e teto de espera.
6. **Script de carga próprio em TypeScript**, em modelo aberto (a taxa de chegada não depende das respostas), com cenários nomeados e resumo comparativo ao final.
7. **Observabilidade mínima:** `GET /metrics` em JSON e uma página `/dashboard` sem dependências, para ver fila, espera e erros em tempo real.

## 3. Escopo

A PoC cobre um único endpoint, `POST /orders`, de ponta a ponta. O resto do marketplace fica de fora.

| Dentro | Fora |
| --- | --- |
| Criação de pedido com reserva de cupom de uso único por cliente | Catálogo, carrinho, autenticação, endereço, entrega |
| Fila em memória entre a API e o pagamento | Broker real (SQS, Kafka, RabbitMQ) |
| PSP simulado com limite de TPS e degradação por sobrecarga | Integração com PSP real |
| Notificação ao restaurante (fake, após pagamento confirmado) | Push, WhatsApp, e-mail |
| Modo sem backpressure e modo com backpressure | Persistência, alta disponibilidade, múltiplas réplicas |
| Script de carga, métricas e dashboard simples | Prometheus, Grafana, tracing distribuído |

A PoC é descartável. O objetivo é aprender e demonstrar, não produzir código de produção.

## 4. Requisitos fatiados

Sete fatias, cada uma entregável e verificável sozinha. F0 a F5 formam o mínimo para ver a diferença na prática; F6 é opcional.

| Fatia | Entrega | Requisitos | Pronto quando |
| --- | --- | --- | --- |
| F0 Base | Projeto TypeScript e Docker Compose | RF-00: Fastify com `GET /health`; imagem única; dois serviços (`app-naive` na 3001, `app-bp` na 3002) escolhidos por `MODE` | `docker compose up` sobe os dois e ambos respondem em `/health` |
| F1 Domínio | Pedido e cupom em memória | RF-01: reserva de cupom atômica, uso único por cliente (repetida devolve 409). RF-02: estados `PENDING_PAYMENT`, `PAID`, `PAYMENT_FAILED`. RF-03: notificador fake só após `PAID`, idempotente. RF-04: cupom liberado se o pagamento falha | Testes unitários do domínio passam |
| F2 Fluxo sem backpressure | PSP simulado, fila e consumidor ingênuo | RF-05: PSP com 40 TPS, latência base de 50 ms, 429 acima do limite e latência crescente quando há mais concorrência do que a capacidade. RF-06: fila ilimitada. RF-07: `POST /orders` sempre 202; concorrência do consumidor cresce com a fila (até um teto alto); até 3 tentativas imediatas. RF-08: `GET /orders/:id` | Com 5 req/s tudo confirma em menos de 1 s; com 80 req/s a fila cresce sem parar |
| F3 Observabilidade | Métricas e dashboard | RNF-01: `GET /metrics` com fila, idade da mensagem mais antiga, aceitos, 429, pagos, falhas, chamadas ao PSP por segundo, erros do PSP, latência de confirmação (p50, p95) e % confirmado em até 15 s. RNF-02: `POST /admin/reset`. RNF-03: `/dashboard` com polling de 1 s | Dá para ver os números mudando ao vivo durante uma carga |
| F4 Backpressure | Controle de carga no modo `backpressure` | RF-09: admission control por espera estimada (pendentes dividido pela taxa de drenagem); acima de 10 s devolve 429 com `Retry-After`. RF-10: consumidor com token bucket a 80% do PSP (32 TPS) e concorrência máxima fixa. RF-11: teto da fila derivado do teto de espera. RF-12: admission antes da reserva do cupom (pedido recusado não consome cupom) | Com 80 req/s a fila se estabiliza, o PSP não passa de \~32 TPS e o excedente vira 429 |
| F5 Carga | Script de carga e comparação | RF-13: script TS em modelo aberto, cenários `peak`, `stress`, `burst`, `recovery`, flags `--target` e `--scenario`. RF-14: modo `compare` que reseta, roda o mesmo cenário nos dois alvos e imprime tabela comparativa | Um comando gera a comparação lado a lado |
| F6 Extras (opcional) | Degradação e polimento | RF-15: load shedding, com `GET /recommendations` respondendo 503 antes de qualquer recusa de pedido. RF-16: flag do script para respeitar `Retry-After`. RF-17: relatório final em CSV ou markdown | Os três itens funcionam e estão no README |

**Requisitos transversais.** Mesmo código de domínio, retry e PSP nos dois modos. Cada serviço limitado a 1 CPU no Compose, para a comparação ser justa. Logs por requisição desligados durante a carga. Sem dependência externa em tempo de execução.

## 5. Arquitetura

Cinco componentes no mesmo processo Node, sem rede entre eles. A diferença entre os modos cabe numa linha por componente.

&#91;embedded content: arquitetura da PoC · 5 componentes, 2 modos\]

O caminho do pedido é o mesmo nos dois modos. A API e o consumidor, em destaque, são os únicos pontos que mudam: a recusa na entrada e o ritmo fixo de pagamento.

**Fluxo de um `POST /orders`**

1. A API valida o corpo. No modo `backpressure`, estima a espera (pendentes dividido por `DRAIN_TPS`) e devolve 429 se passar de `MAX_WAIT_S`.
2. Reserva o cupom (uso único por cliente) e grava o pedido como `PENDING_PAYMENT`.
3. Enfileira o pagamento e responde `202` com o `orderId`.
4. O consumidor tira da fila e chama o PSP, com até 3 tentativas. No modo `naive` ele escala com a fila; no `backpressure`, anda a 32 TPS.
5. Pagamento aprovado: pedido vira `PAID` e o restaurante é notificado. Pagamento recusado: pedido vira `PAYMENT_FAILED` e o cupom é liberado.

## 6. Contrato e parâmetros

| Endpoint | Para que serve | Respostas |
| --- | --- | --- |
| `POST /orders` | Cria o pedido: reserva cupom, grava `PENDING_PAYMENT`, enfileira o pagamento | `202` com `orderId`; `409` cupom já usado pelo cliente; `429` com `Retry-After` (só no modo `backpressure`) |
| `GET /orders/:id` | Consulta o status e os tempos do pedido | `200` com `status`, `createdAt`, `paidAt`; `404` |
| `GET /metrics` | Foto das métricas do serviço | `200` JSON |
| `GET /dashboard` | Página HTML com polling de `/metrics` | `200` |
| `POST /admin/reset` | Zera fila, pedidos, cupons e métricas entre execuções | `204` |
| `GET /health` | Liveness | `200` |
| `GET /recommendations` | Endpoint opcional, primeiro a ser degradado (F6) | `200` ou `503` |

Corpo do `POST /orders`: `customerId`, `storeId`, `items` (lista de id e quantidade) e `couponId` opcional. O `orderId` é gerado no servidor e usado como idempotency key na chamada ao PSP.

**Parâmetros por variável de ambiente**, todos com valor padrão para a escala 1:10:

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `MODE` | `naive` ou `backpressure` | Escolhe o comportamento de entrada e do consumidor |
| `PSP_TPS` | 40 | Limite contratual do PSP simulado |
| `PSP_BASE_LATENCY_MS` | 50 | Latência do PSP quando não está sobrecarregado |
| `PSP_TIMEOUT_MS` | 1000 | Tempo máximo que o worker espera pelo PSP |
| `PAYMENT_MAX_ATTEMPTS` | 3 | Tentativas por pagamento, iguais nos dois modos |
| `DRAIN_TPS` | 32 | Ritmo do consumidor no modo `backpressure` (80% do PSP) |
| `MAX_WAIT_S` | 10 | Espera estimada acima da qual a API recusa com 429 |
| `NAIVE_MAX_CONCURRENCY` | 500 | Teto de concorrência do consumidor ingênuo, que escala com a fila |
| `SLA_S` | 15 | Pedido confirmado dentro desse prazo conta como "no prazo" |
| `COUPON_TTL_S` | 120 | Reserva de cupom expira se o pagamento não fecha |

**Modelo do PSP simulado.** Chamadas acima de `PSP_TPS` na mesma janela de 1 s recebem 429. Quando as chamadas em voo passam de `PSP_TPS` vezes a latência base, a latência cresce proporcionalmente, o que dispara timeouts e retries. É esse ciclo que o modo ingênuo vai exibir.

## 7. Cenários e script de carga

O script gera carga em **modelo aberto**: as requisições saem na taxa do cenário, mesmo que o servidor esteja lento. Num modelo fechado (cada cliente espera a resposta antes de mandar a próxima), o servidor lento reduziria a própria carga e esconderia o problema. Cliente de app real não espera ninguém, então o modelo aberto é o honesto.

| Cenário | Perfil de carga | O que mostra |
| --- | --- | --- |
| `peak` | 5 req/s por 20 s, rampa até 42 req/s em 10 s, sustenta por 60 s, volta a 5 req/s por 30 s | O pico do enunciado (417/s dividido por 10), apenas acima do limite do PSP. Mostra se o sistema aguenta o caso base sem degradar |
| `stress` | 5 req/s por 20 s, salta para 80 req/s (o dobro do PSP) por 60 s | A diferença principal: fila sem controle contra fila contida, com retry e timeout amplificando a carga no modo ingênuo |
| `burst` | 5 req/s, rajada de 150 req/s por 10 s, volta a 5 req/s | O disparo de push da campanha. Mostra a fila absorvendo a rajada curta e quanto tempo leva para esvaziar |
| `recovery` | 80 req/s por 30 s e depois 5 req/s por 90 s | Quanto tempo o sistema leva para voltar ao normal depois do pico |

**O que o script imprime, a cada segundo:** taxa enviada, quantidade de 202, 429 e erros ou timeouts, p95 de latência do `POST`, e (lidos de `/metrics`) fila, idade da mensagem mais antiga, pagos por segundo e erros do PSP. Ao final, um resumo com totais e o % de pedidos confirmados dentro do `SLA_S`. No modo `compare`, o resumo dos dois alvos sai lado a lado.

**Hipóteses a validar no cenário `stress`** (não são resultados medidos):

| Métrica | `naive` | `backpressure` |
| --- | --- | --- |
| Fila | Cresce sem parar | Estabiliza perto do teto (\~320 itens) |
| Idade da mensagem mais antiga | Cresce para dezenas de segundos | Fica abaixo de \~10 s |
| Erros do PSP (429 e timeout) | Altos, com retries somando carga | Próximos de zero |
| Pagos por segundo | Cai abaixo do limite do PSP depois que ele degrada | Constante, perto de 32 |
| 429 devolvidos pela API | Zero | Cerca de 48 por segundo (80 menos 32) |
| Pedidos confirmados no prazo | Poucos, porque quase tudo estoura o SLA | Quase todos os aceitos |

Se o resultado não bater com a hipótese, isso também é achado: ajustamos o modelo do PSP ou os parâmetros e registramos o motivo.

## 8. Docker, estrutura e como rodar

**Estrutura do repositório**

```text
backpressure-poc/
  docker-compose.yml
  Dockerfile
  package.json
  tsconfig.json
  README.md
  src/
    server.ts            bootstrap, escolhe o modo por MODE
    config.ts            variáveis de ambiente e padrões
    domain/
      coupons.ts         reserva atômica, uso único por cliente
      orders.ts          estados e transições do pedido
    infra/
      queue.ts           fila em memória com idade da mensagem mais antiga
      psp-sim.ts         PSP simulado (TPS, latência, degradação)
      token-bucket.ts    ritmo do consumidor no modo backpressure
      notifier.ts        notificador fake
      metrics.ts         contadores e percentis
    modes/
      naive.ts           aceita tudo, consumidor escala com a fila
      backpressure.ts    admission control + consumidor com ritmo fixo
    routes/
      orders.ts  admin.ts  dashboard.ts
  load/
    run.ts               executor em modelo aberto e relatório
    scenarios.ts         peak, stress, burst, recovery
```

**Docker Compose.** Uma imagem, três serviços. O `loadtest` só sobe quando chamado (profile `tools`) e fala com os apps pelos nomes de serviço.

```yaml
services:
  app-naive:
    build: .
    environment: [MODE=naive]
    ports: ["3001:3000"]
    cpus: 1
  app-bp:
    build: .
    environment: [MODE=backpressure]
    ports: ["3002:3000"]
    cpus: 1
  loadtest:
    build: .
    profiles: ["tools"]
    entrypoint: ["npx", "tsx", "load/run.ts"]
    depends_on: [app-naive, app-bp]
```

**Roteiro de demonstração**

1. `docker compose up --build -d` sobe os dois serviços.
2. Abrir `http://localhost:3001/dashboard` (ingênuo) e `http://localhost:3002/dashboard` (backpressure) lado a lado.
3. `docker compose run --rm loadtest --scenario=stress --target=naive` e observar a fila e a idade da mensagem mais antiga subindo.
4. `docker compose run --rm loadtest --scenario=stress --target=bp` e observar a fila estabilizando e os 429 aparecendo.
5. `docker compose run --rm loadtest --scenario=stress --compare` para a tabela comparativa final.
6. Repetir com `burst` e `recovery`, e mexer em `DRAIN_TPS` e `MAX_WAIT_S` para ver o efeito de cada parâmetro.

Para medir bem, feche aplicações pesadas na máquina: o gerador de carga e os dois apps compartilham o mesmo host.

## 9. Alternativas, consequências e próximos passos

**Alternativas consideradas**

| Alternativa | Por que não agora |
| --- | --- |
| LocalStack com SQS real | Mais fiel, mas adiciona infraestrutura, configuração e ruído que escondem o conceito. Boa evolução depois da PoC |
| k6 para a carga | Excelente ferramenta, mas o script em TypeScript deixa o modelo aberto e as métricas explícitos e legíveis, que é o objetivo didático |
| Uma única instância com rotas `/v1` e `/v2` | PSP e fila compartilhados misturariam os dois experimentos e atrapalhariam a comparação |
| Redis ou RabbitMQ no Compose | Mais peças para o mesmo aprendizado; a fila em memória já expõe idade, teto e ritmo |

**Consequências positivas**

- Experimento repetível, local e barato, com a diferença causada só pelo controle de carga.
- Vocabulário compartilhado para o time: admission control, drenagem, idade da mensagem mais antiga, teto de espera.
- Material reaproveitável como demo e como base para a história de um caso de system design.

**Riscos e limitações**

- O PSP simulado é um modelo. Ele reproduz a retroalimentação positiva, mas não a rede, o ruído e os modos de falha reais.
- O event loop do Node é single-thread e pode saturar antes do PSP simulado. Mitigação: handlers mínimos, logs desligados e escala 1:10.
- Em memória não há durabilidade nem concorrência entre processos, então a reserva de cupom é trivialmente atômica. Em produção isso exige escrita condicional (por exemplo, no DynamoDB).
- Os números absolutos não valem para produção. O que vale é o formato das curvas e a relação entre carga e capacidade.

**Próximos passos depois da PoC**

1. Trocar a fila em memória por SQS no LocalStack e usar `maxConcurrency` no consumidor.
2. Mover o token bucket para Redis, para valer com várias réplicas da API.
3. Exportar métricas para Prometheus e Grafana e alarmar pela idade da mensagem mais antiga.
4. Levar a mesma lógica para o caso de Pix (rajadas no SPI) como segundo exemplo da narrativa.
