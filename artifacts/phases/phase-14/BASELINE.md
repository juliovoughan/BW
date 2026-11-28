# Fase 14 — Baseline congelada

A entrada ocorreu em 27 de novembro de 2026. A branch era `main`, a árvore estava limpa e o SHA completo era `e84bfdf94d3ff46f2df010ca7a8cdc13e90352ef`. Um diff entre `545c0c1072ca219aef3f9240a75934e485afb432` e essa referência confirmou identidade em `packages`, `apps`, dependências e configurações de compilação/testes. Os ensaios da Fase 13 continuam históricos, com a Fase 12 referenciada por `bea79827090f848e77abbec3feef36e5a0095f03`. O upload atual está arquivado com fins de linha LF e hashes da cópia e do original. [Proveniência e hashes](14.0-audit/baseline-provenance.json) · [Pedido da Etapa 14.0](14.0-audit/request-original.txt) · [Resultados da Fase 13](../phase-13/phase-summary.md)

## Ambiente e verificações atuais

| Indicador | Valor observado |
| --- | --- |
| Runtime e gestor | Node v24.19.0 e npm 11.9.0 |
| Hardware e limites | Intel Xeon Platinum 8573C, Linux x86_64, duas CPUs efetivas, limite cgroup de 8 GiB |
| Espaço à entrada | 56.365.056 B no overlay persistente e 5.226.229.760 B na tmpfs volátil |
| TypeScript | 5.9.3, ES2022, estrito, resolução Bundler e `noUncheckedIndexedAccess` |
| Vitest | 3.2.7, ambiente Node, timeout 60.000 ms, `packages/**/*.test.ts` e `tests/**/*.test.ts` |
| `npm run check` | Código 0. Typecheck, 757 testes em 116 ficheiros, validação de conteúdo e build aprovados |
| Avisos do build | Anotações Rollup em Zod e chunk principal minificado >500 kB |

[Log integral](14.0-audit/checks.log) · [TypeScript](../../../tsconfig.json) · [Vitest](../../../vitest.config.ts) · [Script de verificação](../../../package.json)

## Configuração operacional congelada

| Área | Configuração |
| --- | --- |
| Runtime | Novos mundos sem opção usam `phase04`. Um save sem seletor restaura `phase03`. `phase12` e `phase13` são explícitos e continuam disponíveis. Os modos válidos constam da matriz. |
| Persistência | Save portátil, configuração do mundo, fila de ações, checkpoint segmentado, cabeçalho/deltas do journal e envelope segmentado do BCCS usam versão 1 nos respetivos domínios. O plano derivado do cache de ações tem versão própria 1. |
| Scheduler | `WorldScheduler`, relógio lógico inteiro em minutos. Teto de 1.000.000 tarefas por avanço. No runtime o teto padrão por instante é `max(10000, min(1000000, 2 * pendingCount))`, ajustável pelo chamador. |
| ARP | `phase09`–`phase13` criam recuperação ativa por padrão, com opção API `recovery`. Limites padrão: 24 opções, 32 nós, profundidade 4 e backoffs de 10/30/180 minutos, até 1.440. |
| CTS | Ausente na criação/restauro sem `causal`. Quando fornecido, padrões de 1 horizonte, 64 operações, 8 ms cooperativos, 1 MiB residente e preparação em segundo plano desativada. A profundidade máxima é 3. |
| LOD cognitivo | Limiares padrão 600 m e 2.000 m, histerese de 80 m. Opção explícita `brainDistances` nos workloads expandidos. |
| Profundidades | Na `phase12`, `actionPlanningLimit` pode integrar o save. Na `phase13`, 1–5, padrão 3, é parâmetro de sessão para janelas derivadas de trabalho. |
| BCCS | Limites padrão de disco de 8 MiB para Turn Cache e 32 MiB para World Cache, RAM quente 2 MiB, escrita pendente 1 MiB e idade máxima 7 dias. |
| Cache de planos | `phase13` cria cache quente de 1 MiB/4.096 atores por padrão, com persistência dependente do adaptador fornecido e de chamadas explícitas do anfitrião. |

[Workloads](14.0-audit/runtime-workload-matrix.md) · [Runtime e flags](../../../packages/simulation/src/runtime.ts#L42) · [Save](../../../packages/core/src/persistence.ts#L8) · [Checkpoint](../../../packages/core/src/storage/checkpoint.ts) · [Journal](../../../packages/core/src/storage/journal.ts) · [Scheduler](../../../packages/core/src/scheduler.ts#L184) · [ARP](../../../packages/core/src/recovery/model.ts#L75) · [CTS](../../../packages/simulation/src/causal/scheduler.ts#L96) · [LOD](../../../packages/simulation/src/population/brains.ts#L4) · [Limites BCCS](../../../packages/core/src/computational-cache/types.ts#L78)

## Reprodução

```sh
git show -s --format='%H %s' e84bfdf
git diff --exit-code 545c0c1 e84bfdf -- packages apps package.json package-lock.json tsconfig.json vite.config.ts vitest.config.ts
node --version
npm --version
npm ls --depth=0
npm run check
```

Reexecutar na referência congelada ou numa árvore cuja equivalência de fontes e dependências foi confirmada. Em workspace novo, instalar a partir de `package-lock.json` com `npm ci`, após verificar espaço. O workspace auditado já tinha dependências correspondentes e concluiu a verificação com o espaço disponível.
