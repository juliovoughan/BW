# Fase 12 — fila de intenções

O piloto pareado avançou 24 horas nas variantes `phase11` e `phase12` para 10, 100, 300, 1.000 e 3.000 habitantes. Em 3.000, o CPU dos avanços passou de 110,31 s para 123,37 s. As pernas com primeiro movimento físico passaram de 4.126 para 4.233 e o save portátil de 26.426.529 para 30.303.744 bytes. Os ensaios usaram a seed `phase06-endurance-v1`, 24 avanços de 60 minutos e uma execução por variante. [Tabela completa](artifacts/phases/phase-12/pilot-comparison.csv) · [Resultados e resistência](artifacts/phases/phase-12/phase-summary.md)

# Complemento da Fase 05 — medições

Referência congelada `9a67ef5`; comparação usa os mesmos ficheiros completos `phase04`, gerados uma vez, mesma seed e dependências, com três processos por variante/cenário. A primeira série alternou versões; as três referências foram reutilizadas na série otimizada final, executada depois. Não se afirma ordem alternada nessa série final. Todos os JSON e IDs de manifesto V1 coincidiram. Sem GC forçado nem aumento do heap.

| NPCs × dias | Save MiB | Referência mediana ms | Otimizado mediana ms | Otimizado min–máx ms | RSS máximo antes → depois MiB |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 300 × 8 | 7.37 | 4852.87 | 577.04 | 566.42–599.40 | 365.45 → 279.92 |
| 3000 × 15 | 69.54 | 50176.38 | 4779.72 | 4712.70–4837.39 | 796.57 → 1336.21 |

A melhoria de escrita ficou perto de 8–10 vezes nestes casos. O cenário grande teve aumento de RSS, apesar de os buffers individuais serem limitados: não é redução universal de RAM. Os máximos incluem parse, escrita, carga, auditoria e runtime. Picos/endpoints não identificam sozinhos leak ou quantidade de memória viva. Primeira versão otimizada e probes descartados também estão preservados.

Após integrar a correção de cache concorrente, uma revalidação no código `a3ae2fb` do mesmo save grande (72.923.118 bytes) escreveu em 4739.86 ms, carregou em 1202.13 ms e teve máximo RSS 1340.81 MiB. O hash e o ID do manifesto continuam iguais. Essa revalidação é uma amostra, não outra mediana. O encoder é o mesmo da série final; a correção de cache posterior afeta leituras concorrentes e foi testada separadamente.

O caso grande usa o workload `phase04` e 72.923.118 bytes. Não se apresenta a diferença entre estas medições e os 119 segundos/119MB da entrega inicial como uma comparação equivalente: eram estados e workloads diferentes.

## Descarga financeira e recuperação

Dois ensaios funcionais executaram um mundo quente e outro com arquivo financeiro por lote, journal real em filesystem e recuperação a meio. São processos independentes, uma execução por modo, sem alegação de medianas de performance. Os hashes incluem todo o mundo canónico hidratado, RNG e scheduler, normalizando apenas a codificação reversível dos recibos.

| NPCs × dias | Ledger quente: registos / JSON bytes | Modo frio: registos ativos / JSON bytes | Registos externos | Hash futuro igual | RSS máximo quente → frio MiB |
| ---: | ---: | ---: | ---: | --- | ---: |
| 300 × 30 | 35713 / 5759588 | 46 / 7251 | 35667 | Sim | 387.93 → 392.75 |
| 3000 × 3 | 47802 / 7414332 | 34 / 5569 | 47768 | Sim | 741.42 → 714.71 |

JSON bytes refere-se apenas ao array financeiro ativo, não ao tamanho de todos os dados vivos ou da metadata de arquivo. A cache é limitada; páginas completas são recuperáveis. O pico inclui hidratação portátil final e verificações, que voltam a materializar o histórico. Em 300/30 dias o heap usado no endpoint foi 224.840.056→137.947.848 bytes, mas o máximo RSS  subiu ligeiramente; isso não certifica uma redução geral do processo. Houve pequenos smoke tests independentes durante parte do primeiro ensaio; os tempos destes ensaios são validação funcional, não comparações rigorosas de CPU.

Resultado: 326 testes/45 ficheiros aprovados, TypeScript/conteúdo/build aprovados e cinco verificações Chromium de journal/histórico em IndexedDB real. Cenários incluem admissão atómica, reservas, óbito/perda da oferta, continuidade cognitiva, deduplicação/consolidação, falhas e corrupção. CLI em seis lotes duráveis e exportação portátil foram exercitadas.

Dados integrais: [checkpoint-final-comparison.json](artifacts/followups/phase05-completion/checkpoint-final-comparison.json), [revalidação atual](artifacts/followups/phase05-completion/checkpoint-current-revalidation.json), [300/30dias](artifacts/followups/phase05-completion/long-continuity.json), [3.000/3dias](artifacts/followups/phase05-completion/scale-continuity.json). APIs e limites em [PHASE05_COMPLETION.md](docs/PHASE05_COMPLETION.md).

---

# Entrega inicial da Fase 05 — resultados históricos


A série final pertence ao commit operacional `00e0d66`, com referência rastreada `3358beb`. Node 24.19.0 em Linux/x64, AMD EPYC 9V45; três CPUs/9,73 GiB visíveis, cgroup limitado a duas CPUs/8 GiB. Não se aumentou o heap Node. O relatório identifica SHA256 dos ficheiros da simulação, de apps/tools e das configurações; a auditoria adicional inclui os adaptadores Node e o harness de medição. A referência contém helpers diagnósticos não rastreados (`runtimeDirty:true`); os ficheiros rastreados da engine antiga permaneceram intactos.

Cada caso simula 1.440 minutos em 24 avanços de 60, seed `blackwater-benchmark-v1`. Há cinco processos medidos e um aquecimento adicional por população/variante, mais um mundo pequeno de aquecimento dentro de cada processo. Ordem alternada, sem GC forçado nem remoção de outliers: 90 processos ao todo, 75 medidos e 15 aquecimentos.

O tempo de simulação soma os avanços síncronos; criação, snapshot, serialização, parse e restauração são custos separados. p95 e máximo referem-se aos 120 passos das cinco medições de cada grupo, não ao percentil de cinco totais. RSS é o maior máximo de processo observado entre os cinco processos, incluindo aquecimento e persistência. Heap amostrado pode perder picos síncronos. Dispersão é observacional, sem intervalo de confiança. Custos por tarefa agendada incluem os eventos e consequências disparados nesse contexto: o tempo de `economy.market` não isola todo o trabalho económico provocado por decisões populacionais.

## Comparação equivalente: regras da Fase 04

Todos os hashes iniciais/finais, inclusive aquecimentos, coincidiram entre referência e código atual. As regras e a quantidade de trabalho são iguais. Os tempos de simulação ficaram próximos; não se declara aceleração geral de CPU.

| NPCs | Referência mediana ms | Atual mediana ms | Variação | Atual min–máx ms | Atual Q1–Q3 ms | p95 / máximo do passo ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 286.61 | 294.34 | +2.70% | 283.29–324.28 | 288.75–306.09 | 26.05 / 42.98 |
| 300 | 779.25 | 774.71 | -0.58% | 736.67–797.89 | 772.44–775.34 | 60.91 / 95.10 |
| 1000 | 2442.49 | 2487.27 | +1.83% | 2359.95–2569.96 | 2399.87–2561.44 | 203.95 / 310.13 |
| 3000 | 7910.24 | 7896.52 | -0.17% | 7866.68–8204.10 | 7894.94–7968.91 | 651.93 / 877.59 |
| 10000 | 32511.42 | 32515.95 | +0.01% | 32213.90–32836.75 | 32501.38–32591.51 | 2391.18 / 3347.30 |

| NPCs | Snapshot ms, antes → depois | Parse/validação ms, antes → depois | Restauração ms, antes → depois | RSS máximo MiB, antes → depois |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 13.25 → 9.64 | 11.59 → 6.53 | 15.15 → 9.28 | 141.93 → 136.05 |
| 300 | 38.93 → 26.76 | 29.79 → 17.86 | 42.41 → 25.51 | 268.88 → 223.00 |
| 1000 | 137.75 → 107.98 | 91.49 → 63.23 | 141.16 → 87.24 | 396.23 → 387.18 |
| 3000 | 530.22 → 453.88 | 327.14 → 232.43 | 582.75 → 429.60 | 806.26 → 819.04 |
| 10000 | 1768.73 → 1498.84 | 1316.81 → 905.66 | 2047.77 → 1462.12 | 1733.31 → 1727.72 |

O máximo RSS de 3.000 habitantes nesta série aumentou ligeiramente. Não se generaliza a redução de RSS observada nos perfis repetidos de saves maiores a todos os processos ou seeds. Pausas GC e alocações transitórias permanecem nos dados brutos.

## Workload expandido: economia e demografia

Esta série acrescenta produção temporal, preços, decisões empresariais, logística e migração. O estado e as regras diferem da comparação equivalente.

| NPCs | Mediana ms | Min–máx ms | Q1–Q3 ms | p95 / máximo do passo ms | Save MiB | Máximo RSS MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 337.16 | 318.86–356.97 | 334.68–338.23 | 25.42 / 41.90 | 0.65 | 136.50 |
| 300 | 892.50 | 841.84–951.93 | 868.05–920.46 | 70.47 / 133.73 | 2.00 | 220.37 |
| 1000 | 2793.56 | 2690.79–2872.48 | 2692.61–2821.85 | 220.21 / 364.20 | 7.03 | 388.29 |
| 3000 | 8939.80 | 8855.88–9187.62 | 8911.70–8974.88 | 691.48 / 1061.58 | 21.55 | 729.28 |
| 10000 | 36295.08 | 35641.82–36596.26 | 36041.51–36313.61 | 2678.50 / 3650.21 | 71.37 | 1520.60 |

As 90 execuções concluíram conservação monetária/alimentar/água/carga, integridade e restauração exata do save, sem erros do bus. A carga expandida também audita fornos e materiais. Dados integrais: [benchmarks-final.json](artifacts/phases/phase-05/benchmarks-final.json); pares e hashes: [optimization-comparison.json](artifacts/phases/phase-05/optimization-comparison.json). A primeira série de 90 processos foi conservada como `benchmarks-before-cache-fix.json`; não foi misturada com estas medianas.

## Perfis repetidos de memória

A comparação específica de persistência tem 36 processos isolados (30 medidos/6 aquecimentos), mesmo workload `phase04`, save completo e candidato congelado identificado pelos fingerprints. Medianas do máximo RSS: 300/8 dias 436.002.816→378.359.808 bytes (-13,22%); 3.000/1 dia 728.387.584→676.569.088 (-7,11%); compactação 300/8 dias 452.284.416→367.284.224 (-18,79%). O heap e o tempo GC do caso 3.000 aumentaram: heap mediano 380.032.816→392.748.424 bytes; GC 653,55→713,16 ms. Não são promessas de redução universal.

O hash completo/tamanho lógico coincidiu em todas as amostras. [MEMORY05.md](docs/MEMORY05.md) apresenta etapas, tabelas, limites e técnicas não adotadas; [memory-comparison-final.json](artifacts/phases/phase-05/memory-comparison-final.json) conserva outliers e todas as amostras.

Estes resultados são headless neste servidor. Não medem GPU nem hardware Android, não certificam ausência de leaks e não tornam o scheduler síncrono apropriado a avanços longos na UI. Históricos ainda crescem e o mundo operacional permanece na RAM.

## Resistência e continuidade — Fase 05

Os três casos usam `phase05-endurance-v1` e processos separados para percurso contínuo, prefixo e continuação restaurada. Todos completaram conservação diária de dinheiro, equivalentes alimentares/água/carga/fornos/materiais, integridade a cada dez dias e no final, sem erros do bus nem evidência de desenvolvimento pendente. O hash completo normalizado de mundo, RNG e scheduler coincidiu nos três pares. Só se normaliza a representação exata dos recibos.

| NPCs × dias | Avanço contínuo s | Verificação total s | Save final MiB | Máximo RSS MiB | Fila pendente min–máx | Checkpoint s |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 × 90 | 72.09 | 176.38 | 28.78 | 614.59 | 38–43 | 10.64 |
| 3000 × 30 | 363.90 | 962.89 | 202.06 | 1845.12 | 99–115 | 119.42 |
| 10000 × 1 | 44.65 | 216.45 | 71.24 | 1237.01 | 217–217 | 58.62 |

São execuções únicas prolongadas, não cinco repetições. A verificação total inclui os três processos, auditorias, gravação, carregamento e digest. O checkpoint ocorre nos dias 45/90, 15/30 e 1/1; o stress de um dia testa restauração ao final, enquanto os outros dois testam consequências futuras. Não se tentou o caso opcional 3.000/90 dias, preservando o orçamento e registando o crescimento observado.

No fim dos 30 dias, às 07:00, havia 3000 residentes, 95 com fome ≥90 e 8200 pães no retalho. O percurso produziu 178786 unidades, concluiu 18 projetos e registou 15 contratações, 32 partidas e 32 regressos. Preços finais de pão: 112–124cêntimos. As curvas incluem escassez e fome anteriores; este instantâneo não prova equilíbrio universal nem duração diária da fome. A seed e as regras diferem do ensaio histórico da Fase 04; não se apresenta a diferença de cidadãos famintos como uma comparação causal equivalente.

O save de 3.000/30 dias tem 211.876.292 bytes e o maior RSS foi 1.934.753.792 bytes. Buffers limitados não eliminam o estado/histórico vivo. O checkpoint do dia 15 levou 119,42 s e a carga 3,61 s: consistência aprovada, mas a latência de escrita exige otimização. O crescimento do save não foi ocultado como se as melhorias de cópias reduzissem todos os custos.

Dados completos, checkpoints, fases de memória/GC e comandos: [endurance.json](artifacts/phases/phase-05/endurance.json). A tentativa anterior interrompida pelo coordenador permanece arquivada; não é OOM nem ensaio aprovado.

## Cópias de frete e caminhos de persistência

O microbenchmark de frete usa 40 adultos, 1.000 encomendas geradas pelas APIs reais, 300 operações de metadados, 30 operações de aquecimento e cinco processos por estratégia. O controlo profundo executa as mesmas regras do `TransportDraft`; o resultado completo inicial/final coincide em todos os dez processos. É um ensaio de cópia de metadados com histórico, sem representar o custo completo de uma cidade.

| Estratégia | Mediana ms | Min–máx ms | Maior heap amostrado MiB | Maior RSS do processo MiB |
| --- | ---: | ---: | ---: | ---: |
| deep | 350.18 | 334.98–369.29 | 59.54 | 143.61 |
| cow | 49.88 | 47.18–53.03 | 43.14 | 112.44 |

A redução observada resulta de copiar só os registos alterados, preservando todas as encomendas. RSS inclui a preparação/validação da fixture; heap é amostrado. Os zeros de GC são eventos observados pelo harness, não prova de ausência de GC/alocações. [transport-copy-comparison.json](artifacts/phases/phase-05/transport-copy-comparison.json) conserva todas as repetições.

As alternativas de escrita têm uma amostra isolada por caminho/cenário. Os quatro hashes e tamanhos lógicos coincidem com os cenários legados da comparação repetida. A tabela apresenta máximos observados desse único processo; não mistura estas observações com medianas de cinco processos nem declara melhoria estatística.

| NPCs × dias | Caminho | RSS máximo MiB | Heap amostrado MiB | External MiB | ArrayBuffers MiB | Escrita ms | Carga ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 × 8 | stream | 334.75 | 139.89 | 5.54 | 2.85 | 1612.07 | 178.16 |
| 300 × 8 | segmented | 401.75 | 125.84 | 157.00 | 130.15 | 4551.76 | 158.40 |
| 3000 × 1 | stream | 694.15 | 331.67 | 5.44 | 2.47 | 4543.74 | 670.76 |
| 3000 × 1 | segmented | 593.86 | 326.93 | 151.35 | 114.04 | 14558.09 | 479.54 |

Escrita é a chamada de escrita atómica em fluxo ou de checkpoint completo. Carga em fluxo soma leitura+parse/validação+restauração; carga segmentada inclui I/O, hashes, reconstrução e runtime de ownership privado. Auditorias/hashes adicionais da ferramenta estão separados nos perfis, mas entram nos picos RSS do processo. Não se mede apenas o tamanho do mundo vivo.

Na segunda gravação sem alterações, 300/8 dias reutilizou 280 páginas e escreveu zero páginas novas, mas levou 4.278,83 ms; 3.000/um dia reutilizou 422 páginas e levou 15.324,20 ms. A redução de escrita física não equivale a eliminar a travessia/CPU. O caminho segmentado aumentou bastante external/ArrayBuffers neste perfil, apesar dos buffers individuais limitados. Journal, otimização do layout e latência de gravação permanecem trabalho futuro. Dados em [persistence-paths-summary.json](artifacts/phases/phase-05/persistence-paths-summary.json) e nos quatro perfis completos.

## Interpretação económica

Os cenários A–F passaram conservação, integridade e ausência de erros; o resultado macro não é garantido pelo código de saída. A completou dez projetos e terminou com 1.759 pães em stock, mas ainda tinha 140/600 cidadãos com fome elevada às 07:00. B encerrou cinco empresas e perdeu os 100 residentes urbanos: fome final zero nesse caso não é recuperação. C não demonstra um ciclo completo de expansão e falência; D não possui controlo causal pareado nesse harness. O teste de integração com dois NPCs cobre separadamente a perda contraproducente de trabalho essencial. O ensaio adicional E confirma entrega da encomenda original, continuação após snapshot/fromSave e rejeição de duplicação. F operou 14 dias sem encerramentos, mas os resumos financeiros registam perdas; não se declara equilíbrio financeiro permanente.

O diagnóstico independente de 3.000 habitantes/10 dias seguido de 24 horas observou 798–4.827 pães agregados, fome elevada entre zero e 1.931 cidadãos e duas roturas locais. Às 07:00 dos dias 5 e 6 anteriores, todas as lojas estavam sem pão. A recuperação de disponibilidade posterior não apaga a crise nem prova alimentação concluída para todos. Seeds, condições e limites estão em [SCENARIOS05.md](docs/SCENARIOS05.md), e a interpretação com fontes verificadas em [economic-observations.json](artifacts/phases/phase-05/economic-observations.json).

---

# Resultados históricos — Fase 04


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


## Fase 06 — metodologia e otimizações de armazenamento

Fonte implementada: `87eda19`. A referência é `610913c`. A simulação `phase05` e a expansão `phase06` são medidas em séries separadas; só as variantes do mesmo workload/seed/comandos podem ser comparadas como antes/depois.

O ambiente foi substituído durante esta execução: o baseline inicial usou AMD EPYC 9V45; os ensaios finais usam Intel Xeon Platinum 8573C, Node 24.19.0, quota de dois núcleos e limite cgroup de 8 GiB. A mesma referência intacta, com o mesmo hash final de 100 cidadãos/um dia, passou de 334,34 ms para 3486,77 ms num diagnóstico posterior. São amostras isoladas em máquinas distintas, não uma regressão atribuível ao código nem estimativa de desempenho da versão final. Todas as épocas e tentativas estão preservadas.

A serialização em fluxo foi medida em cinco processos independentes por variante, cada um aquecido com o mesmo save de 3.000 cidadãos/15 dias do workload `phase04`, 72.923.118 bytes. Não é o novo workload urbano da Fase 06. O hash do ficheiro e de cada exportação é `371f78cbd00c79c341c74001d92ef92272e45d613411e601930cc97273cf6bb1`; o hash de `stream.ts` medido coincide com a implementação final.

| Operação equivalente | Referência | Fase 06 |
| --- | ---: | ---: |
| Exportação JSON, mediana de 5 | 12467.99 ms | 4112.17 ms |
| Menor–maior tempo | 11879.25–14774.23 ms | 3424.42–4552.17 ms |
| Maior RSS do processo | 589.29 MiB | 604.47 MiB |

A melhoria é de CPU/tempo de serialização; o RSS aumentou e não é apresentado como redução de RAM. JSON nativo só é usado em subárvores com limite demonstrado. As entradas brutas, aquecimento, CPU, memória e limites de observação de GC estão em [stream-save.json](artifacts/phases/phase-06/optimizations/stream-save.json).

A inspeção seletiva compara o mesmo cidadão de um checkpoint de 300 cidadãos/um dia. Cinco processos por variante, sem cache de checkpoint; o cache de ficheiros do sistema estava aquecido pela criação do checkpoint. A leitura completa valida todas as dependências; a seletiva valida manifesto e dependências selecionadas, portanto esta comparação mede consultas distintas que devolvem o mesmo cidadão, não duas ativações completas da engine.

| Consulta | Mediana | Bytes lidos |
| --- | ---: | ---: |
| Cidadão selecionado | 16.28 ms | 734,390 |
| Save completo e seleção posterior | 88.43 ms | 2,051,034 |

O hash do cidadão coincidiu em todas as amostras. Dados: [selective-checkpoint.json](artifacts/phases/phase-06/optimizations/selective-checkpoint.json). A ativação de uma simulação continua a carregar o estado operacional completo.

O SoA Float64 com lifecycle/materialização e a cópia conservadora de cidadãos mutáveis não justificaram adoção: no ensaio numérico de 3.000 registos/1.000 atualizações, objetos levaram cerca de 10,78 ms e SoA 16,33 ms, além da materialização. A cópia conservadora mediu 604,43 ms contra 472,65 ms da cópia completa no workload isolado. O caso congelado é sintético. Fontes, todas as amostras e limites estão em `optimizations/soa-lifecycle-v2.json` e `optimizations/citizen-cow.json`. Nenhuma destas experiências substitui os cidadãos do runtime.

As séries populacionais e de resistência finais da Fase 06 são registadas a seguir e nos relatórios próprios; números não executados não são inferidos a partir deste microbenchmark.


## Fase 06 — avanço populacional final

Código final `48e4efd`, seed `blackwater-benchmark-v1`, um dia lógico em blocos de 60 minutos. Populações pequenas: cinco processos medidos e um de aquecimento por população, além do aquecimento interno descartável. O caso de 3.000 é uma única execução de stress. Sem renderização, GC forçado ou aumento do heap.

| População | Amostras | Simulação mediana s | Mín–máx s | p95 por bloco s | Maior bloco s | Máximo RSS MiB | Save MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 5 | 5.18 | 3.13–9.41 | 0.69 | 2.00 | 175.03 | 0.82 |
| 300 | 5 | 15.87 | 14.87–22.45 | 1.87 | 3.72 | 280.67 | 2.38 |
| 1,000 | 5 | 23.66 | 20.23–28.38 | 2.98 | 4.44 | 511.55 | 8.20 |
| 3,000 | 1 | 162.06 | 162.06–162.06 | 26.11 | 32.55 | 918.67 | 25.04 |

O stress de 10.000 foi interrompido pelo limite de 600 segundos do comando completo (código 124). Não existe hash final nem aprovação de um dia completo. As amostras parciais do SO observaram pico RSS de cerca de 1,24 GB, mas não certificam o pico de toda a tentativa. Ver [benchmarks-10000-attempt.json](artifacts/phases/phase-06/benchmarks-10000-attempt.json).

A primeira versão da Fase 06 (`87eda19`) permanece em `benchmarks.json` e `benchmarks-3000-single.json`. A invalidação seletiva posterior reduziu as atualizações industriais em 100/300/1.000 de 1.505/2.403/6.747 para 881/757/1.167, com 410/848/1.685 lotes em ambos os casos. Em 3.000, foram 19.365 → 2.884 atualizações e 5.047 lotes em ambos. O hash inicial coincide; revisão, contadores e estado final completo diferem. Esta mudança de política é documentada e não é apresentada como equivalência binária entre versões.

Não foi demonstrado ganho de tempo global. Em 100 e 300, os tempos posteriores foram maiores; em 1.000, próximos; em 3.000, a amostra posterior também foi maior. O diagnóstico do legado intacto e as faixas dos ensaios mostram grande variabilidade do host. Não se apagam essas amostras nem se atribui à filtragem uma aceleração geral que as medições não comprovam.

A comparação equivalente do workload legado foi executada separadamente, mantendo todos os hashes iniciais e finais exatamente iguais à referência `610913c`:

| População | Referência, mediana s | Código 87, mediana s | Amostras por variante |
| ---: | ---: | ---: | ---: |
| 100 | 1.18 | 1.16 | 5 |
| 300 | 3.59 | 3.17 | 5 |
| 1,000 | 10.89 | 11.74 | 5 |

Em 1.000 o candidato ficou aproximadamente 7,8% mais lento na mediana, com faixas sobrepostas. Um ensaio adicional do legado em `48e4efd` manteve os mesmos hashes. Estes são dados de preservação e custo, não uma promessa de maior desempenho. Fonte dos dados finais: [benchmarks-post-optimization.json](artifacts/phases/phase-06/benchmarks-post-optimization.json), [benchmarks-3000-post-optimization.json](artifacts/phases/phase-06/benchmarks-3000-post-optimization.json) e [optimization-comparison.json](artifacts/phases/phase-06/optimization-comparison.json).


## Resistência final da Fase 06

300 cidadãos/30 dias: seis processos isolados concluídos, com execução contínua, prefixo de 15 dias e retoma nas variantes hot e tiered. Os quatro percursos finais de 30 dias produziram o mesmo SHA-256 completo do JSON portátil; os dois prefixos de 15 dias também coincidiram entre si. Mundo, ledger arquivado, RNG e scheduler entram na comparação, sem eliminar campos ou normalizar contadores.

Hash final: `01ad50ca25ddc9940026565f63573447b5b42767b4e832ab4a4506ff3959e795`. JSON portátil completo: 15,992,146 bytes.

| Variante contínua | Avanço acumulado s | Maior RSS do processo MiB | Transações residentes no dia 30 | Transações arquivadas |
| --- | ---: | ---: | ---: | ---: |
| Hot | 312.18 | 421.06 | 48,650 | 0 |
| Tiered | 202.55 | 436.65 | 46 | 48,604 |

Esses tempos de resistência incluem um processo concorrente dedicado ao ensaio de 3.000 e não são comparados como benchmarks equivalentes de desempenho. O máximo RSS tiered foi maior neste caso; a retirada de registos quentes é real, mas não demonstra redução geral de RSS. Não surgiram biografias elegíveis no percurso; o arquivo morno adicional foi verificado separadamente pelos testes reais de morte/pendências/hidratação.

Foram mantidos 300 residentes no fim deste cenário e concluídos 11 projetos, entre habitação e instalações produtivas, com materiais e trabalho contabilizados. No horário amostrado, 07:00, 65 cidadãos tinham fome ≥90/100. Isso não certifica escassez durante todo o dia; é uma observação económica a acompanhar, sem introduzir dinheiro ou alimento para forçar equilíbrio.

Os dados diários, picos, eventos de GC, fila, conservação e todos os percursos estão em [endurance-300-30d.json](artifacts/phases/phase-06/endurance-300-30d.json). O ensaio maior e a recuperação curta são registados separadamente quando concluídos; os períodos e custos não serão misturados.


O ensaio maior completou **15 dias**, como prefixo de um cenário potencial de 30, com população inicial de 3.000 e **2.856 residentes no fim**. Todas as auditorias diárias passaram. O avanço acumulado foi 2347.67 s; a verificação total, sob concorrência, 2415.30 s. Maior RSS do processo: 1405.90 MiB. JSON portátil: 77,941,681 bytes. O checkpoint levou 34.76 s e declarou 77,943,594 bytes de segmentos, distintos dos bytes de ficheiros retidos no diretório.

Esse ensaio revelou uma divergência de ativação: a fila perdia 16 tarefas de rendas já encerradas. O mundo e o RNG eram idênticos. A correção `7559bea` limpa novas rendas na saída e conserva filas históricas durante load. A leitura posterior do checkpoint antigo reproduziu exatamente `3675a9e128b01f4c4272470ea997a97a760d21e2833afdc830e6c188a63aad95`, incluindo 2.986 tarefas, sem normalização. O leitor foi configurado com páginas de 512 KiB, correspondendo ao writer; o CLI padrão de 256 KiB recusara esse orçamento maior. A tentativa recusada e a divergência inicial foram preservadas.

A recuperação curta adicional comparou três trajetórias de 14 horas em 3.000 cidadãos: 420→1260 diretamente, 420→900→1260 por checkpoint e por journal/arquivo frio. Os três finais coincidem em 23.821.085 bytes. Esse caso não é apresentado como vários dias de resistência.

**Limite económico importante:** no snapshot das 07:00 do dia 15, 2.670 dos 2.856 residentes tinham fome ≥90/100, média 98,70; ocorreram 144 partidas. Conservação e persistência passaram, mas a cidade não está economicamente equilibrada. A resposta ao défice produtivo/alimentar, o acesso e a coordenação com importações pagas são prioridades de expansão. Não se adicionou comida ou dinheiro para alterar esses resultados.

3.000/30 dias e 3.000/90 dias permanecem não executados. Os resultados completos estão em [endurance.json](artifacts/phases/phase-06/endurance.json), [recovery-3000-short.json](artifacts/phases/phase-06/recovery-3000-short.json) e [storage-metrics.json](artifacts/phases/phase-06/storage-metrics.json). Bytes lógicos, bytes de ficheiros e blocos alocados são separados. Diretórios com versões históricas/journal não são comparados a um único checkpoint como se tivessem a mesma retenção.

## Fase 07 — comparações controladas de cálculos equivalentes

O ambiente reiniciou entre tentativas: Intel Xeon 8573C no primeiro período e AMD EPYC 7763 no segundo, mantendo quota de dois CPUs, 8 GiB e Node 24.19. Não se combinam estes períodos numa mediana. Os relatórios `environment.json` e `environment-after-restart.json` preservam as configurações observadas.

No segundo período foram medidos processos independentes, com um aquecimento e cinco repetições por variante/população. Cada amostra executou o mesmo dia lógico, seed, workload congelado da Fase 06 e comandos em blocos de 60 minutos. A ordem das variantes roda entre repetições. Hashes completos iniciais/finais, RNG, scheduler e bytes portáteis coincidem; não se normalizaram campos. A resposta alimentar nova é uma alteração comportamental e fica fora desta comparação de otimizações.

| População | CPU mediana original | Só contexto adiado | Contexto + cópia de tabelas tocadas |
| ---: | ---: | ---: | ---: |
| 100 | 1.741,543 ms | 1.887,307 ms | 1.648,893 ms |
| 300 | 4.397,637 ms | 4.411,772 ms | 4.359,703 ms |
| 1.000 | 16.660,556 ms | 16.429,300 ms | 16.241,253 ms |

O contexto isolado ficou pior em 100 NPCs e praticamente empatou em 300. Uma contagem separada comprovou 4.550→1.446 construções de contexto em 100 NPCs, com exatamente as mesmas 2.471 decisões; isso representa menos construções, **não uma aceleração de CPU de 68%**. O diagnóstico anterior de 90.785 operações referia-se a consultas por cidadão, não à construção de 90.785 contextos.

A validação integral de propriedade permaneceu ativa. Uma segunda experiência comparou a variante com cópia apenas das tabelas tocadas com a mesma variante acumulando totais durante as travessias obrigatórias:

| População | CPU mediana antes | CPU mediana com uma travessia |
| ---: | ---: | ---: |
| 300 | 4.714,255 ms | 4.349,018 ms |
| 1.000 | 16.626,647 ms | 16.788,981 ms |

Também aqui existe um resultado desfavorável em 1.000. Os intervalos, máximos, p95 dos turnos, RSS e GC estão em [optimization-comparison.json](artifacts/phases/phase-07/performance/optimization-comparison.json) e [validation-comparison.json](artifacts/phases/phase-07/performance/validation-comparison.json). Outras tarefas disputavam a quota de CPU: CPU do processo e tempo de parede foram separados, a contenção foi declarada e nenhum outlier foi eliminado. Estes dados não demonstram aceleração geral nem redução geral de RSS.

O profiling V8 e os custos por scheduler/resolver/cérebro são observacionais. Categorias inclusivas sobrepõem-se e não devem ser somadas. Serialização, validação, checkpoint, load e instrumentação do controlador são registados separadamente do avanço lógico. Os ensaios CTS distinguem preparação, latência após confirmação, CPU total, dependências, I/O e memória quente; a reabertura inclui o custo da primeira sessão.

Os resultados de resistência e alimentação da Fase 07 ficam no seu próprio diretório de evidências. Um prefixo confirmado ou uma tentativa incompleta não é um ensaio de duração total concluído. Os resultados históricos acima permanecem históricos.

## Fase 07 — revisão corrigida e custo observado

O runtime corrigido é `999fc2f`, impressão digital `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`. O commit posterior `56976c8` altera ferramentas de relatório/profiling e um relógio de teste; não altera esse runtime. A reprodução alimentar usa seed `phase06-endurance-v1`, workload `phase06`, os mesmos 3.000 cidadãos iniciais, hash inicial completo e avanços de 60 minutos. O alvo novo de 30 dias tem um prefixo diretamente comparável de 15 dias; os resultados de durações distintas não são misturados.

| Indicador no dia 15, às 07:00 | Reprodução anterior | Revisão corrigida |
| --- | ---: | ---: |
| Residentes | 2.856 | 2.968 |
| Fome armazenada ≥90 | 2.670 (93,49%) | 213 (7,18%) |
| Fome média | 98,70 | 69,13 |
| Pão produzido acumulado | 20.648 | 81.348 |
| Consumos acumulados (`life.stats.consumed`) | 30.368 | 84.857 |
| Fornos instalados | 5 | 22 |

Os dados completos e os 16 pares diários, incluindo o estado inicial, estão em [corrected-economic-comparison.json](artifacts/phases/phase-07/food/corrected-economic-comparison.json). A recuperação é parcial e não monótona: um snapshot às 07:00 não caracteriza todas as horas do dia. O resultado depende de importações pagas finitas, investimento, logística e trabalho real. As intervenções controladas anteriores, incluindo o aumento de consumo que não melhorou fome, permanecem em [FOOD07](docs/FOOD07.md). Um ensaio separado alterou apenas o clima e demonstrou o bloqueio indevido de comer/dormir em abrigo; as regras corrigidas não criam refeições ou dinheiro.

### Perfil instrumentado de 3.000 habitantes por um dia

A ferramenta `phase07-profile-v2`, no AMD EPYC 7763 com quota de dois CPUs e concorrência declarada, mediu **74,40 s de CPU** e **170,71 s de parede** no avanço. O p95 dos 24 avanços horários foi 23,19 s; o máximo, 35,28 s. São quantis de turnos de uma amostra, não cinco repetições independentes. O maior RSS do processo foi **749,65 MiB**, incluindo aquecimento, verificação e persistência; não demonstra redução de RSS.

O save completo de **25.797.198 bytes** manteve o hash após checkpoint e load. A gravação levou 10,91 s e o load 3,88 s; validação e exportação são custos separados do avanço. O controlador liberta profiler e engine antes do readback; os perfis v1 permanecem com a ressalva de que retinham uma referência ao primeiro runtime. Não houve GC forçado. Relatório: [corrected-single-owner-3000-1d-summary.json](artifacts/phases/phase-07/performance/corrected-single-owner-3000-1d-summary.json).

A amostragem continua a apontar validação integral de contratos de propriedade repetida em cobranças individuais, sincronização ampla de propriedade, cópias e commits de mobilidade/coortes. As tabelas tocadas são copiadas de forma mais estreita, mas a validação integral permanece. Custos estatísticos de parede, CPU do processo e tempos inclusivos do resolver/scheduler não podem ser somados.

### CTS e duas caches

A matriz corrigida `phase07-cts-v3` concluiu **648 processos**, incluindo 108 repetições de aquecimento e **540 medições**, para 100/300/1.000 habitantes, esperas máximas de 0/4/16/64 ms e um horizonte. Cada processo aquece também outro mundo de 100 habitantes por 60 minutos, liberta-o e executa o workload medido de 120 minutos, com quatro ações de 30 minutos. São oito modos e um controlo adicional com a mesma intervenção local. As versões anteriores `788eb2b`/v2 permanecem separadas, incluindo os seus resultados desfavoráveis.

Os **84 grupos de tratamento com cinco medições** tiveram mediana positiva das diferenças relativas de CPU total contra o controlo da mesma repetição: **+6,34% a +74,89%**. Em **78/84**, essa mediana das diferenças relativas também foi positiva para a soma das latências após confirmar as ações. São comparações pareadas antes de calcular a mediana, não razões entre medianas independentes. A maior mediana da fração de intenções reutilizadas, sobre reutilizadas mais recalculadas, foi **1,72%**. Todos os pares comparáveis conservaram o hash canónico completo. A correção não implica vantagem de desempenho: o CTS fica **desligado por padrão**. Fonte completa: [corrected-repeated-matrix.json](artifacts/phases/phase-07/cts/corrected-repeated-matrix.json); as medições de outros horizontes/populações têm os seus próprios parâmetros e não entram nestas percentagens.

O teto de espera é orçamento real, sem dormir artificialmente. Preparação, dependências, I/O, encerramento e trabalho descartado contam para CPU total; a latência pós-confirmação exclui o tempo de preparar. A reabertura inclui o custo da primeira sessão. Os relatórios conservam p95, máximos, memória, GC, bytes e custos por etapa; uma melhoria isolada de latência não certifica CPU ou RAM menores.

A comparação corrigida de três horizontes mediu quatro grupos com cinco repetições, em 100/300 habitantes, espera de 16 ms e modos memória/ambas contra o scheduler original. As medianas das diferenças relativas pareadas de CPU total foram **+19,98% a +51,27%**; os quatro grupos também pioraram a soma das latências. A maior fração mediana de intenções reutilizadas foi **0,49%**. Aumentar o horizonte não melhorou estes cenários. A matriz adicional corrigida de 3.000 concluiu os 18 processos dos oito modos e controlo com intervenção, mas tem uma única medição por configuração e não fornece medianas de cinco repetições.

O [relatório CTS final](artifacts/phases/phase-07/cts/summary-cache-results-final.txt) preserva **1.404 ficheiros de workers**, dos quais 1.176 medições e 228 aquecimentos, separados por fonte, versão de ferramenta e configuração. Houve **1.084 comparações tratamento/controlo com hash exato**, incluindo 908 medidas, sem divergências. Estes totais incluem versões anteriores; não constituem uma série única de desempenho. Os ficheiros brutos e respetivos hashes ficam no índice do relatório.

### Resistência corrigida

| Cenário | Estado efetivamente confirmado |
| --- | --- |
| 300 habitantes / 30 dias | PASSED; execução contínua e 15 dias + retoma têm os mesmos 31 hashes diários completos. |
| 3.000 / 15 dias | Prefixo concluído e verificado; hash `6281dd0a84537ff55f1983b2569173ee9552968986a901883a41febbf533e9df`. |
| 3.000 / 30 dias | PASSED, com retoma explícita aos 15 dias; hash `a228f0059849ac2667f9fcf7fc549df5b5cefddc72e6a2b8dad8eefaf51c7a8a`, 227.932.365 bytes. |
| 10.000 / um dia | PASSED; hash `0d4f45b2a6c8d9568b114750e05ae1b13424db651426428012c26c8d1bea1f29`, 86.306.496 bytes. |
| 3.000 / 90 dias | NOT_RUN. |

O candidato anterior `788eb2b` de 10.000 atingiu primeiro o orçamento de parede e, numa retoma explícita, falhou com `SchedulerLoopError` numa rajada finita de rendas. São **TIMED_OUT** e **FAILED_RUNTIME** de tentativas diferentes; não foram OOM. A revisão corrigida concluiu o dia, preservando a proteção contra loops genuínos. Diretórios de tentativas, versões e comandos estão em [endurance](artifacts/phases/phase-07/endurance). O [resumo da fase](docs/PHASE07.md) identifica as limitações restantes.

O ensaio corrigido de 3.000 concluiu os 30 dias em 5 de novembro de 2026, às 09:03:19 UTC, no minuto lógico 43.620. No fim havia 3.000 residentes, 530 com fome ≥90 (17,67%) e média 76,63; estavam instalados 23 fornos, com 18 expansões concluídas, 174.552 unidades produzidas e 175.588 consumidas acumuladas. O dia 23 tinha registado 1.762/2.984 com fome ≥90 (59,05%). A série completa é mantida: o resultado melhor do dia 15 não demonstra recuperação sustentada, e o indicador diário não caracteriza todas as horas. A fila final tinha 3.109 tarefas. O período de 30 dias não tem controlo antigo equivalente de 30 dias; só o prefixo de 15 entra na comparação antes/depois.

Os 31 limites confirmados, incluindo o inicial, passaram integridade e conservação. A leitura final noutro processo reproduziu exatamente o SHA e os 227.932.365 bytes e verificou conservação contra os totais originais, não apenas contra o mundo acabado de carregar. É uma execução retomada e uma recuperação final; **não** uma segunda execução contínua completa de 3.000 por 30 dias. Prova: [corrected-3000-30d-recovery.json](artifacts/phases/phase-07/endurance/corrected-3000-30d-recovery.json).

Nos limites observados a fila variou entre 3.075 e 3.115 tarefas, mas o save cresceu de 13,4 a 227,9 MB, cerca de 17 vezes. O maior RSS observado no processo foi **2.574.516.224 bytes (2.455,25 MiB)**. O estado histórico e os checkpoints retidos continuam a crescer; fila limitada e buffers de I/O controlados não demonstram memória residente limitada. Não existe recolha automática geral de blobs históricos. Os detalhes e tentativas estão em [endurance.json](artifacts/phases/phase-07/endurance.json).

As matrizes CTS acima fixaram `persistMinimumCostMs: 0` para exercitar persistência de todos os cálculos admitidos. O padrão da API é 0,05 ms; a configuração medida fica identificada no código versionado do driver. Estes resultados não são uma certificação do desempenho de outra política de persistência. O custo adicional também aparece nos modos sem disco.

## Fase 08 — auditoria prolongada, sem novas regras

Execução principal em 5 de novembro de 2026, ferramentas `04a7b56`, runtime com hash idêntico a `999fc2f`, Node 24.19.0, quota de 2 CPUs, container de 8 GiB e heap declarado de 5 GiB. Seed `phase06-endurance-v1`, workload `phase06`, CTS/BCCS/journal não ativos. Os controlos e análises posteriores de 10/11 de novembro pertencem a outros epochs e não entram nas medianas ou totais do principal.

| Medida principal | Resultado |
|---|---:|
| Dias completos / população inicial e final | 60 / 3.000 e 3.000 |
| Fronteiras / leituras horárias | 61 / 1.441 |
| CPU user+system das tentativas | 137,11 min |
| Parede ativa das tentativas | 127,09 min |
| Avanço instrumentado CPU / parede | 77,04 / 72,19 min |
| Checkpoint CPU / parede | 40,55 / 36,36 min |
| Hash/exportação CPU / parede | 13,36 / 13,01 min |
| RSS máximo lifetime | 5.001,95 MiB |
| Save portátil inicial / final | 13.403.060 / 370.947.442 bytes |

A CPU de avanço 51–60 aumentou 1,95% face a 1–10, sem uma curva monotónica simples, e o trabalho efetivo mudou. O tempo total das tentativas quase duplicou entre essas janelas, principalmente em persistência. Síncronos de observação estão incluídos no avanço; o contador de diagnóstico externo não mede todo o overhead. Custos inclusivos por tarefa/resolver não se somam como CPU exclusiva.

O checkpoint final contém 1.007.214 transações e 3.144.528 recibos de desenvolvimento, mantendo 3.001 atores de desenvolvimento (incluindo jogador). Ledger e recibos representam 85,82% dos bytes atribuídos a páginas. Atores não duplicados não demonstram ausência geral de leak; não houve perfil de heap/native ou GC forçado.

A leitura física pós-ensaio encontrou cerca de 3,09 GB alocados pelo filesystem no store, com 61 manifests e páginas partilhadas. Não existe uma série física diária retroativa. Restauração final e continuações de checkpoints 10→11 e 50→51 coincidiram integralmente com o percurso principal. Um replay com V8 aponta validação de propriedades/cópias; é diagnóstico isolado, não uma segunda medição comparável dos 60 dias.

Dados completos, p95/p99, máximos, GC, custos por cérebro e limites: `artifacts/phases/phase-08/performance-analysis.md`, `persistence-analysis.md`, `report-04-performance.md` e `report-05-memory.md`. Gráficos exportáveis em `artifacts/phases/phase-08/plots/`.

## Fase 09 — experiências e primeira revisão

Os resultados seguintes pertencem à revisão v1 `da2b19c` (runtime `987fc8ab…16dfa4`) ou a experiências congeladas sobre `ef6cc74`. Não certificam a revisão corretiva v2 nem se somam aos 30 dias do seu novo ensaio. Os epochs de 11, 12 e 13 de novembro permanecem separados.

| Experiência equivalente | Repetições por modo | Resultado observado e decisão |
|---|---:|---|
| Validação de propriedades, dia completo, 100 NPCs | 5 | Mediana CPU +1,82%; sem adoção incondicional |
| Mesmo candidato, 1.000 NPCs | 3 | Mediana CPU +4,54%; resultado desfavorável preservado |
| Mesmo candidato, 3.000 NPCs | 1 + 1 com ordem invertida | CPU −12,03% / −3,76%; RSS misto; ganho específico insuficiente para adoção geral |
| Persistência / exportação experimental | Amostras identificadas nos JSONs | Bytes iguais, custos mistos ou piores no mundo completo; candidatos rejeitados |
| ARP on/off, 100 NPCs / um dia | 5 + 1 aquecimento | CPU de processo mediana 3.847,60 → 4.011,03 ms; não ocorreram falhas ARP no workload inicial; mede sobretudo ativação, sem alegação de aceleração |
| CTS/BCCS, 100 NPCs / 240 minutos | 5 + 1 aquecimento, por modo | Hash integral idêntico; medianas CPU original/Turn/World/ambas: 1.071,41 / 1.292,71 / 1.366,86 / 1.413,17 ms; CTS conserva custo adicional neste cenário |

Os dezoito cenários controlados de 10/100/300 NPCs por um dia demonstram backoff sem criar recursos: no caso focal de caixa zero ou ausência de vaga, 71 refeições falhadas passaram a uma; a fome podia continuar em 100. Esse resultado de comportamento não é uma percentagem de aceleração da cidade. O cenário separado de vaga local financiada verifica contratação, salário contabilizado e consumo reais.

A primeira resistência de 3.000 foi cancelada pelo controlador para corrigir defeitos reproduzidos. O runner confirmou **4 dias e 5 horas**, estado `EXTERNALLY_INTERRUPTED`, checkpoint lógico 6480 e hash `0af9f334…600045`. É evidência parcial v1, sem exceção de integridade, e não um teste de 30 dias aprovado. Registos em `v1-controller-cancellation.json` e no store retomável original.

O contador de consumo canónico permanece a referência na v1: metadados que incluíam um estabelecimento entre os atores confundiam a atribuição heurística do observador. A v2 restringe os IDs a personagens; testes reproduzem a refeição real, o erro anterior e a atribuição corrigida. Não foram editadas as evidências da Fase 08.

Dados e limites: `artifacts/phases/phase-09/performance-property-summary.json`, `persistence-decision.json`, `arp-ab-100.json`, `bccs-short.json` e os relatórios de resistência versionados.

## Fase 09 — ensaios finais

A revisão `49f494c` usa a seed `phase06-endurance-v1`, o workload urbano `phase09` e o ARP ativo. O ensaio principal decorreu em processos sequenciais com checkpoints diários. Os custos incluem a instrumentação e a persistência. Cada linha representa uma trajetória.

| População inicial | Duração | Resultado | Bytes do save |
|---:|---:|---|---:|
| 1.000 | 1 dia | PASSED | 8.408.275 |
| 3.000 | 30 dias | PASSED | 234.013.691 |
| 10.000 | 1 dia | PASSED | 86.307.015 |

A trajetória de 30 dias acumulou **122,31 minutos de CPU**, **115,81 minutos de parede nos processos ativos** e **3.367.682.048 bytes de RSS máximo**. A fila terminou com 3.138 tarefas. O consumo acumulado foi de 162.723 unidades alimentares. O snapshot final às 07:00 registou fome ≥90 em 2.041 dos 2.999 residentes. O stress de 10.000 demorou 15,66 minutos de parede. [Séries diárias e horários](artifacts/phases/phase-09/run-data-final) · [Análise](artifacts/phases/phase-09/final-outcomes.md)

Na continuação de 24 horas do checkpoint real da Fase 08, cada um dos dois cidadãos sem dinheiro passou de 47 tentativas falhadas de refeição para uma com ARP e terminou com fome 100 em ambos os modos. A CPU dos processos completos passou de 294,36 para 336,38 segundos neste único par. O efeito comportamental tem custos de processamento mensuráveis. [Comparação histórica](artifacts/phases/phase-09/historical-comparison.md)

No replay 7→8 com amostragem V8, os módulos do ARP representaram 30,98% do tempo amostrado nas funções em execução. A criação do contexto do cidadão concentrou 19,50% do total. Seguiram-se a confirmação de operações de mobilidade (12,70%) e a validação da propriedade (9,93%). O perfil cobre 181.909 amostras de uma janela de avanço. [Atribuição por função](artifacts/phases/phase-09/replay-profile-attribution.json)

Na comparação com o mesmo período e seed da Fase 08, a proporção de residentes com fome ≥90 foi superior na Fase 09 em 570 das 720 horas. O consumo caiu de 175.588 para 162.723 unidades enquanto o stock final de pão no retalho subiu de 8.684 para 11.520. Há uma deterioração alimentar observável nas duas trajetórias comparadas. A contribuição de cada regra continua por determinar. [Comparação das trajetórias](artifacts/phases/phase-09/paired-30d-observations.md)

## Fase 10 — alimentação preditiva, 30 dias e stress

A referência `a1161e9` foi ensaiada com a seed `phase06-endurance-v1`, resolução de observação de 60 minutos e checkpoints diários. O estado inicial de 3.000 habitantes foi comparado integralmente com o controlo corrigido da Fase 09, descontando o campo de workload. O stress e o ensaio principal têm a mesma assinatura de runtime. Cada linha descreve uma trajetória, em Node v24.19, com limite de heap de 5.120 MiB e quota de dois CPUs. [Ambiente](artifacts/phases/phase-10/environment.json) · [Prova de estado inicial](artifacts/phases/phase-10/matched-initial-state.json)

| Workload | População inicial | Período | CPU dos avanços | Pico RSS observado | Save final | Resultado |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `phase09` corrigido | 3.000 | 30 dias | 81,37 min | 2,48 GiB | 228.785.971 B | `PASSED` |
| `phase10` | 3.000 | 30 dias | 75,07 min | 3,55 GiB | 259.751.547 B | `PASSED` |
| `phase10` | 10.000 | 1 dia | 11,19 min | 1,59 GiB | 86.673.287 B | `PASSED` |

Nos 30 dias da Fase 10, os processos usaram 96,04 min de CPU e 90,87 min de parede incluindo persistência e observação. O novo workload iniciou 308.729 viagens pessoais, contra 186.473 no controlo, e executou 42.937 tarefas `recovery.cohort`, contra 99.049. As épocas e as regras de decisão diferem. Um processo do controlo histórico ficou sem medição de fecho, o que limita a comparação dos picos RSS. No ensaio curto com o mesmo driver, 100 habitantes por três dias, a CPU dos avanços passou de 6,06 para 6,30 s. [Relatório completo](artifacts/phases/phase-10/phase-summary.md) · [Perfis confirmados](artifacts/phases/phase-10/measurements/performance.json)

Os dois últimos checkpoints foram relidos com verificação integral. A primeira tentativa de 3.000 da Fase 10 foi parada para corrigir uma regressão após 6 dias e 11 horas confirmadas. Os 60 dias ficaram `NOT_RUN`. [Estado dos ensaios](artifacts/phases/phase-10/measurements/endurance.json) · [Tentativa interrompida](artifacts/phases/phase-10/pre-fix-stop.json)

## Fase 11 — orçamento alimentar, validade e viagens

A revisão `9b1f3f4` foi medida em execução headless com a seed `phase06-endurance-v1`, compras entre as 07h e 21h, ARP ligado, CTS desligado, checkpoint diário e observação a cada hora lógica. Node v24.19.0, quota de dois CPUs, heap de 5.120 MiB e limite de container de 8 GiB. Os custos abaixo são trajetórias singulares. Os 60 dias incluem o mesmo prefixo de 30 dias. [Ambiente](artifacts/phases/phase-11/environment.json) · [Dados e comandos](artifacts/phases/phase-11/measurements/endurance.json)

| Workload | População inicial | Período | CPU dos avanços | Pico RSS observado | Save final | Resultado |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `phase10` | 3.000 | 30 dias | 75,07 min | 3,55 GiB | 259.751.547 B | `PASSED` |
| `phase11` | 3.000 | 30 dias | 73,41 min | 3,36 GiB | 252.487.080 B | `PASSED` |
| `phase11` | 3.000 | 60 dias | 142,42 min | 5,05 GiB | 385.917.942 B | `PASSED` |
| `phase11` | 10.000 | 1 dia | 10,32 min | 1,61 GiB | 87.404.433 B | `PASSED` |

No par mensal, a CPU de avanço caiu 2,2% e o RSS observado 5,3%. A mediana por avanço subiu de 3,34 a 3,64 s, p95 caiu de 20,30 a 19,07 s e p99 subiu de 26,36 a 27,23 s. O checkpoint final demorou 44,23 s, face a 42,13 s no controlo. O piloto de 100 habitantes com o mesmo observador subiu de 6,13 a 6,56 s de CPU de avanço. O novo planeamento modifica o trabalho efetivamente simulado, logo os valores não isolam uma aceleração reproduzível. [Perfis](artifacts/phases/phase-11/measurements/performance.json) · [Persistência](artifacts/phases/phase-11/measurements/persistence.json)

O save cresceu de 13,5 MB na fronteira inicial a 385,9 MB no dia 60. A CPU dos checkpoints nos últimos dez dias foi cerca de 6,9 vezes a dos primeiros dez. O avanço por janelas de dez dias não aumentou monotonamente. Cada restauro final reproduziu hash, bytes e invariantes. O teste de 10.000 habitantes por um dia registou 39 compras planeadas e zero expirações, com cobertura dos custos iniciais da população. [Relatório](artifacts/phases/phase-11/phase-summary.md) · [Memória](artifacts/phases/phase-11/measurements/memory.json)

### Complemento de lotes da Fase 11

O runtime `5c2f1ac` completou 30 dias com 3.000 habitantes, a mesma seed e o mesmo hash inicial da Fase 11 anterior. O restauro final confirmou hash, estado, RNG e scheduler. A nova trajetória acumulou **88,47 min** de CPU nos avanços confirmados, **3,44 GiB** de pico de RSS e **252.384.632 B** de save. A mediana de avanço foi 4,86 s e p95 de 22,13 s. Os valores históricos mensais da tabela acima foram medidos noutro processador. [CPU mensal](artifacts/followups/phase-11-food-lots/measurements/performance.json) · [Restauro](artifacts/followups/phase-11-food-lots/final-3000-readback.json)

O ensaio emparelhado de 30 horas no mesmo tipo de CPU passou em 100, 300, 1.000 e 3.000 habitantes. Com 3.000, a CPU de avanço passou de **253,81 para 356,17 s**, o máximo RSS de 1.065,3 para 1.049,8 MiB e o save de 48.995.225 para 49.585.682 B. Os lotes ativos passaram de 273 para 625 e a média por despensa de 0,034 para 0,112. Os tempos observados incluem o trabalho gerado pela nova trajetória. [Perfis FEFO e expiração](artifacts/followups/phase-11-food-lots/benchmark-summary.md) · [Série diária](artifacts/followups/phase-11-food-lots/monthly/daily-comparison.csv)
