# Passo 2 — Verificação dos checkpoints históricos

Estado: **PASSED**. Três checkpoints de origem, cinco processos sequenciais, avanço mínimo de um minuto por caso. Não foi executado replay de dias completos ou diagnóstico comportamental.

Runtime observado: `2509b76eed12a2fa2b18dc12119d5301bd6cf979b7a5c1284f6e40b190ffc6af`; commit de auditoria `888237dfbd90bf7d5c79f09896ca9e963cdbfe9c`. Node `v24.19.0`. Instrumento SHA-256 `2ef1c92c1c6f1905196f685e6e0accf99a517ffaa8758cf41a0475c635d17690`.

| Caso | Workload restaurado | SHA/bytes nativos | Avanço lógico | Tarefas executadas | Integridade/conservação |
|---|---|---|---|---:|---|
| phase12-day2-native | phase12 | exatos | 3300→3301 | 104 | aprovadas antes/depois |
| phase12-day2-to-phase13 | phase13 | migração; hash novo registado | 3300→3301 | 104 | aprovadas antes/depois |
| phase12-day4-native | phase12 | exatos | 6180→6181 | 106 | aprovadas antes/depois |
| phase12-day4-to-phase13 | phase13 | migração; hash novo registado | 6180→6181 | 106 | aprovadas antes/depois |
| phase11-lots-day2-native | phase11 | exatos | 3300→3301 | 43 | aprovadas antes/depois |

Os três controlos nativos reproduziram todos os bytes e o SHA-256 portátil esperado, que inclui mundo, RNG e scheduler. As duas migrações de Phase12 para Phase13 preservaram, perante o nativo carregado separadamente, relógio, conjunto de cidadãos, RNG, contas, empregos, totais económicos e intenções planned/active/suspended. A mudança de workload e a poda permitida de histórico terminal produzem hashes migrados diferentes por desenho; não foram normalizados para fabricar igualdade.

Os ficheiros progress.json das duas fontes mantêm os SHA-256 fixados em14.0. Configuração, runId, workload, período dos blocos, recovery=true, páginas de512KiB e runtime histórico foram conferidos novamente. Os loaders verificaram os hashes de conteúdo dos blobs ao hidratar cada save. Não foram gravados blobs, slots ou manifestos na origem.

O avanço mínimo prova que cada estado restaurado pode continuar sob o runtime atual sem erro observado; não demonstra ainda o comportamento do pico alimentar, custo de viagens ou repetições ao longo de cinco dias. A comparação de migração cobre os componentes explicitamente listados, não é uma prova formal de equivalência de todos os campos nem comparação de hashes finais entre workloads diferentes.

Comando capturado em checkpoint-validation.command.json:

```sh
/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node /workspace/blackwater-engine/tools/audit/phase14-checkpoints.ts --output artifacts/phases/phase-14/14.1-diagnostics/checkpoint-validation.json --minutes 1
```

Cada filho foi iniciado com --max-old-space-size=5120. Memória/tempos incluem hidratação, validação, exportação e o minuto de avanço; não usar esses valores como benchmark comparável de CPU da cidade. Stderr e códigos de saída de todos os filhos estão no JSON. Nenhum processo desta verificação ficou ativo.
