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

## Resistência prolongada

Seed `phase04-endurance-v1`, workload expandido, avanços de um dia sem comandos externos. Cada caso compara o estado completo normalizado de execução contínua com checkpoint compactado e restauração. Dinheiro, equivalentes pão/farinha/carga e água foram conservados diariamente; a integridade completa foi auditada a cada dez dias e no final. Não ocorreram erros no event bus.

| NPCs × dias | Avanço contínuo s | Verificação total s | Save final MiB | Encontros | Fila pendente min–máx | Equivalência |
| ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 300 × 90 | 71.33 | 170.41 | 48.63 | 38109 | 26–31 | Sim |
| 3000 × 30 | 378.23 | 755.87 | 106.53 | 135541 | 93–96 | Sim |
| 10000 × 1 | 37.58 | 95.74 | 70.24 | 19960 | 210–210 | Sim |

A verificação total inclui ambos os percursos, auditorias, compactação e digest; o avanço contínuo soma somente os dias de um percurso. São execuções únicas prolongadas, não uma série de cinco amostras. O checkpoint ocorre no dia 45/90, 15/30 e 1/1, respetivamente. O stress de um dia testa restauração ao final; a continuidade futura após carga é coberta pelos dois casos maiores em duração.

Os casos de 3.000 e 10.000 usam processos separados por percurso, com máximo RSS de 2120.58 e 2015.59 MiB; estes picos incluem checkpoint/validação. O caso inicial de 300 manteve ambos os mundos no mesmo processo; o maior RSS observado nas amostras foi 1384.71 MiB e não é diretamente comparável.

A primeira tentativa de 3.000 completou os dias, mas abortou por esgotamento do heap ao preparar a comparação final. Foi conservada como falha (código 134). A ferramenta passou a executar percursos separados e calcular um hash em fluxo, comparado em teste com o JSON normalizado nativo, sem omitir dados. A repetição completa passou. O custo elevado de copiar/validar saves continua real.

No final dos 30 dias, às 07:00 lógicas, 2.250/3.000 cidadãos tinham fome ≥90/100, com média 94,47. Esse estado merece investigação de produção, acesso e decisões alimentares; não foi apresentado como uma economia equilibrada. O caso de 10.000/um dia terminou com zero cidadãos nesse limiar. A fila ficou limitada nos cenários medidos, mas o histórico e os saves cresceram.

Relatórios individuais, amostras diárias, hashes e tentativas estão em [endurance.json](artifacts/phases/phase-04/endurance.json). O diagnóstico económico separado pode ser reproduzido com `npx tsx tools/benchmark/economy-diagnostics.ts --population 3000 --days 5 --followup-hours 24`; não modifica regras nem injeta recursos.

Esse diagnóstico de cinco dias, seguido de 24 horas observadas por hora, confirmou um gargalo: cinco mercados servem 3.000 cidadãos; cada atualização produz até 16 lotes de dois pães e o alvo depende dos empregados do mercado, sem dimensionamento para toda a procura regional. Em todas as 24 amostras horárias o stock de pão estava vazio; entre 1.910 e 2.634 cidadãos tinham fome ≥90. Às 07:00 do quinto dia os mercados ainda possuíam 503 unidades de farinha e fundos, e a contraparte exterior possuía 267.408 unidades de farinha. O resultado não pode ser atribuído apenas à exaustão dos recursos exteriores. O balanceamento produtivo e o planeamento perante escassez permanecem pendentes. Um diagnóstico separado de 300 habitantes/30 dias encontrou stock e compras possíveis no mesmo horário, mostrando a importância de medir a escala. Dados integrais em [economy-diagnostics.json](artifacts/phases/phase-04/economy-diagnostics.json) e no ficheiro `.initial.json`.
