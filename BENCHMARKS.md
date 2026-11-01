# Benchmarks da Fase 04

Medição: 2026-11-01T16:42:51.979Z. Node v24.19.0, linux/x64, CPU AMD EPYC 9V45 96-Core Processor. Três CPUs e 9,73 GiB visíveis ao sistema; o cgroup observado limita a execução a duas CPUs e 8 GiB de RAM. Metadados completos em [environment-quota.json](artifacts/phases/phase-04/environment-quota.json).

Cada cenário simula 1.440 minutos, em 24 avanços de 60 minutos, seed blackwater-benchmark-v1. São cinco processos de medição independentes por população/versão, mais uma amostra de aquecimento separada conservada no relatório. Cada processo também aquece o motor com outro mundo de 100 cidadãos por 240 minutos lógicos. Sem GC forçado. A ordem é alternada entre original, otimizado e expandido a cada repetição; não foram removidas amostras desfavoráveis.

Tempo de simulação exclui arranque, aquecimento, criação, snapshot, serialização e parse; todos estes custos estão registados separadamente. p95 e máximo abaixo referem-se aos passos lógicos das cinco medições. Memória é o máximo RSS do processo, incluindo aquecimento e validação; não é memória isolada do mundo. Dispersão é o intervalo observado e o intervalo interquartil, sem inferir um intervalo de confiança.

## Comparação equivalente da otimização

Referência congelada: commit 284c567. Motor otimizado: commit 0ea1832. O workload phase03 mantém os sistemas e regras existentes. Todas as amostras, incluindo aquecimentos, produziram os mesmos hashes iniciais e finais nas duas versões, os mesmos contadores e os mesmos tamanhos de save.

| NPCs | Original mediana ms | Otimizado mediana ms | Redução | Otimizado min–máx ms | Otimizado Q1–Q3 ms | p95 / máximo do passo ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 323.79 | 239.00 | 26.19% | 216.14–243.77 | 237.34–240.63 | 16.98 / 23.67 |
| 300 | 843.23 | 563.34 | 33.19% | 537.00–594.98 | 551.15–565.86 | 43.80 / 49.01 |
| 1000 | 2563.80 | 1679.98 | 34.47% | 1603.89–1749.37 | 1678.51–1745.24 | 132.43 / 146.70 |
| 3000 | 8042.31 | 5599.73 | 30.37% | 5540.56–5671.14 | 5545.67–5601.53 | 377.75 / 442.31 |
| 10000 | 30700.64 | 22895.21 | 25.42% | 22478.75–23127.40 | 22751.22–23066.54 | 1441.67 / 1659.23 |

O diagnóstico identificou clonagens de reputação para ler booleanos no contexto populacional. A consulta interna passou a ler o estado canónico sem criar essas cópias; seletores públicos mantêm retorno destacado. O perfil detalhado, com categorias por cérebro, está em [profiling.json](artifacts/phases/phase-04/profiling.json). Tempos instrumentados incluem overhead e categorias sobrepostas, por isso não substituem esta série de comparação.

## Workload expandido

Esta série inclui encontros sociais, conhecimento/rumores, objetivos, ecologia e frete. O seu estado e trabalho por cidadão são diferentes dos da Fase 03; os valores não são usados como uma comparação de otimização equivalente.

| NPCs | Mediana ms | Min–máx ms | Q1–Q3 ms | p95 / máximo do passo ms | Save MiB | Máximo RSS MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 290.98 | 286.12–308.71 | 289.63–307.60 | 24.84 / 34.26 | 0.74 | 128.31 |
| 300 | 773.43 | 749.59–776.61 | 761.02–774.83 | 57.02 / 90.86 | 2.17 | 180.90 |
| 1000 | 2378.42 | 2334.77–2529.63 | 2366.58–2383.13 | 195.69 / 282.33 | 7.08 | 346.32 |
| 3000 | 7880.95 | 7746.05–8049.93 | 7866.54–7945.22 | 626.75 / 888.38 | 21.35 | 706.23 |
| 10000 | 32218.73 | 31701.05–32520.52 | 32045.66–32287.63 | 2379.80 / 3240.24 | 70.16 | 1499.60 |

As 90 execuções completaram auditoria de integridade e conservação de dinheiro, equivalentes pão/farinha/carga e água, sem erros do event bus. Custos por motor, cérebros, decisões, recibos, tamanhos, CPU e RSS de cada processo estão em [benchmarks.json](artifacts/phases/phase-04/benchmarks.json); hashes e comparações em [optimization-comparison.json](artifacts/phases/phase-04/optimization-comparison.json).

## Compactação de recibos

Cenário: 300 cidadãos, oito dias na carga expandida, cinco transformações medidas do mesmo snapshot após aquecimento. 43718 IDs preservados; 7308259 → 6811908 bytes (6.79% menos no save completo). A compactação é opcional e exata; não elimina histórico financeiro ou factos sociais.

Medianas: compactação completa 219.14 ms; serialização validada 56.43 → 39.19 ms; parse/validação 88.39 → 56.26 ms. As 26 tarefas pendentes foram preservadas e mais um dia produziu consequências idênticas após normalização reversível dos recibos. Amostras e extremos em [compaction.json](artifacts/phases/phase-04/compaction.json).

## Limites

Estas medições são headless neste container, sem PixiJS, GPU, IndexedDB ou Android real. Não estabelecem fluidez de telemóvel. O scheduler continua síncrono e os passos grandes podem bloquear a interface. JSON inclui cópia/validação; o histórico continua a crescer mesmo com recibos menores.

As evidências das fases anteriores estão preservadas nos respetivos diretórios. Números históricos de uma execução fria não são apresentados como se fossem amostras desta metodologia.
