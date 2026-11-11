# Relatório 4 — CPU e latência

Estado: **PASSED**. Dias completos confirmados: **60/60**; duração lógica confirmada: 60.0000dias. Fonte: `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`.

Dados das janelas de10dias em performance-windows.json; perfis detalhados permanecem nos JSONL do ensaio. Turnos foram deduplicados por intervalo lógico para evitar contar duas vezes as linhas do runner e do profiler. A mediana de tempos derivados é a média dos dois centrais seNpar; p95/p99 usam o elemento de índice floor(N*q), limitado aN−1. P99 não é apresentado com menos de100turnos.

| Dias | Completos | Turnos | CPU avanço ms | Parede avanço ms | Mediana CPU/dia ms | Mediana turno ms | p95 ms | p99 ms | Máximo ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1–10 | 10 | 240 | 761764.33 | 727109.15 | 72565.28 | 2236.30 | 8932.06 | 11769.78 | 13491.69 |
| 11–20 | 10 | 240 | 702313.54 | 661201.33 | 70104.30 | 1705.03 | 10154.70 | 11532.93 | 11564.58 |
| 21–30 | 10 | 240 | 781166.43 | 717630.20 | 75420.26 | 2132.54 | 10505.77 | 11530.72 | 12552.17 |
| 31–40 | 10 | 240 | 809898.07 | 759794.85 | 78878.07 | 2460.57 | 10259.90 | 11282.48 | 11888.70 |
| 41–50 | 10 | 240 | 790643.34 | 733070.73 | 80343.79 | 2282.38 | 10700.00 | 11467.22 | 11645.69 |
| 51–60 | 10 | 240 | 776582.64 | 732374.10 | 76570.17 | 2361.78 | 10642.94 | 11339.39 | 11515.41 |

## Tarefas e resolvedor

| Tarefa | Execuções | Parede inclusiva ms | Máximo desde attach ms |
|---|---:|---:|---:|
| population.cohort | 1261471 | 1972819.90 | 821.94 |
| mobility.person | 375873 | 1301133.41 | 606.74 |
| property.rent | 179488 | 504060.94 | 174.34 |
| society.region | 4857 | 215262.46 | 813.55 |
| development.process | 206841 | 195428.26 | 373.52 |
| autonomy.cohort | 72644 | 26814.48 | 103.95 |
| environment.update | 4108 | 21694.51 | 122.14 |
| property.review | 60 | 7523.10 | 420.93 |
| property.project | 2238 | 5519.72 | 48.86 |
| mobility.cargo | 996 | 4858.13 | 74.96 |
| development.decay | 1505 | 4244.59 | 20.45 |
| industry.review | 1440 | 4073.42 | 351.41 |
| demography.review | 60 | 2618.40 | 224.50 |
| industry.production | 17403 | 1383.96 | 32.90 |
| economy.market | 17609 | 1060.66 | 7.57 |
| economic.business | 300 | 996.69 | 54.10 |
| demography.arrival | 42 | 510.48 | 20.40 |
| transport.reorder | 480 | 442.41 | 7.64 |
| player.needs | 5715 | 379.45 | 25.01 |
| ecology.update | 854 | 226.76 | 8.16 |
| economic.entry | 60 | 154.89 | 5.73 |
| transport.delivery | 226 | 96.97 | 1.55 |
| narrative.scan | 829 | 78.98 | 9.82 |
| economy.expense | 60 | 37.18 | 2.09 |
| economic.project | 18 | 3.16 | 0.48 |

As contagens individuais/coletivas de decisões são 959359, 937004 e 3642634. Operações por cérebro, eventos, comandos propostos e comandos confirmados são discriminados; propostas rejeitadas não contam como efeitos aplicados.

Os custos por origem do resolvedor, comandos e fases de CPU ficam em subsystem-costs.json e nos perfis brutos. As máximas não são diferenças diárias. Há 61 perfis de fronteira/dia. Custos de scheduler, resolver, população e outros motores são inclusivos e podem sobrepor-se. Não se somam para obter CPU total. Comparações tardias devem controlar número de decisões, transações, população e história; aumento de latência não identifica sozinho uma fuga ou regressão.


## Atribuição e comparação por janela

Fonte: [performance-analysis.md](performance-analysis.md). Métricas e limites originais preservados.


Foram confirmados **60 dias completos**, em seis processos sequenciais de dez dias. As medições principais pertencem a **5 de novembro de 2026**, runtime `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`, ferramentas congeladas `04a7b56`. Esta análise foi realizada em 10 de novembro, sem alterar a engine ou reexecutar os 60 dias.

## Totais e âmbito

CPU registada nas seis tentativas: **137.11 min**; parede somada: **127.09 min**. O intervalo entre início da primeira e fim da última tentativa foi 127.19 min. São deltas `process.cpuUsage` desde a entrada do runner; bootstrap TypeScript/configuração e CPU dos controladores não estão incluídos. CPU pode exceder parede por threads do runtime/IO/GC.

Avanço lógico instrumentado: **77.04 min CPU**, **72.19 min parede**, 1440 turnos de 60 minutos. As fronteiras do profiler de fases são ligeiramente diferentes das do timer do runner. Observações horárias/escritas têm um contador próprio (30.80 s parede), mas os observadores síncronos no EventBus estão incluídos no avanço e no resolver. Pureza canónica não demonstra overhead nulo.

Pico RSS lifetime dos workers: **5 001.95 MiB**. Foram usados `--max-old-space-size=5120`, com limite efetivo V8 registado e container 8 GiB. Isso é configuração declarada do ensaio, sem alterar o MemoryBudget canónico.

## Janelas comparáveis por idade de processo

|Dias|CPU avanço s|Parede avanço s|Mediana turno ms|p95 ms|p99 ms|Parede tentativa s|RSS lifetime MiB|
|---|---:|---:|---:|---:|---:|---:|---:|
|1–10|761.76|727.11|2 236.30|8 932.06|11 769.78|865.39|1 779.74|
|11–20|702.31|661.20|1 705.03|10 154.70|11 532.93|944.41|2 513.85|
|21–30|781.17|717.63|2 132.54|10 505.77|11 530.72|1 171.69|3 121.72|
|31–40|809.90|759.79|2 460.57|10 259.90|11 282.48|1 395.88|3 733.73|
|41–50|790.64|733.07|2 282.38|10 700.00|11 467.22|1 545.31|4 034.10|
|51–60|776.58|732.37|2 361.78|10 642.94|11 339.39|1 702.66|5 001.95|

O avanço não apresenta uma degradação progressiva simples: CPU 51–60 vs 1–10 sobe **1.95%**, com máximo da janela no período 31–40. A mediana por turno sobe 5.61%, p95 sobe 19.15% e p99 varia -3.66%. A população, o clima, decisões, movimento e trabalho efetivo mudam; os contadores completos estão no JSON. Decisões cognitivas medidas passam de 970285 na primeira janela para 884732 na última, pelo que tempo por decisão também não isola uma causa.

A parede da tentativa aumenta **96.75%** e a CPU registada **101.42%**; a maior subida está no processamento do estado e persistência. Checkpoint 51–60 custa 641.61 s parede contra 94.58 s inicialmente; hash/exportação passa de 29.00 a 227.03 s.

## Fases de custo

|Fase|Chamadas|CPU s|Parede s|
|---|---:|---:|---:|
|engine.advance|1440|4 622.02|4 330.92|
|checkpointMs|61|2 433.00|2 181.58|
|hashAndExportMs|66|801.58|780.52|
|validation|61|223.59|208.47|
|load|5|72.34|68.10|
|sourceGuardMs|61|4.72|4.78|

Checkpoint representa cerca de 29.58% da CPU registada; hash/exportação, 9.74%. São operações executadas de verdade. Os rótulos não capturam todo o bootstrap/finalização/observação e custos sobrepostos não devem ser somados como CPU de subsistemas independentes.

## Subsistemas — atribuição de parede, não CPU exata

|Tipo de tarefa|Execuções|Parede inclusiva s|Média inclusiva ms/chamada|
|---|---:|---:|---:|
|population.cohort|1261471|1 972.82|1.56|
|mobility.person|375873|1 301.13|3.46|
|property.rent|179488|504.06|2.81|
|society.region|4857|215.26|44.32|
|development.process|206841|195.43|0.94|
|autonomy.cohort|72644|26.81|0.37|
|environment.update|4108|21.69|5.28|
|property.review|60|7.52|125.39|
|property.project|2238|5.52|2.47|
|mobility.cargo|996|4.86|4.88|

A população é o maior grupo de trabalho agendado medido; deslocações pessoais e rendas também são relevantes. Esses tempos incluem resolver e subscritores síncronos. Custos de resolver, operações populacionais e tarefas sobrepõem-se; não se somam para obter CPU. Categorias como `economy-live` não representam sozinhas todo o custo económico: compras, salários, produção e transporte aparecem noutras origens. O JSON preserva os três cérebros e operações de elegibilidade, contexto, necessidades, utilidade, planeamento, consequências e agendamento.

## Memória e GC

GC nas tentativas: 50151 ocorrências, 373.86 s acumulados e pausa máxima 715.48 ms. Estes tempos sobrepõem-se a CPU/parede e podem ter callbacks entregues após a operação que os provocou.

O maior sample RSS foi 5237686272 bytes no dia 60, `periodic:checkpointMs`, com heapUsed 2404432968 bytes, heapTotal 2812104704 bytes e external 5234449 bytes. Arrays/buffers não dominam esse pico observado. O padrão é compatível com estado canónico maior, alocações transitórias de checkpoint e retenção/fragmentação do runtime; **não prova fuga de memória**. Não foi feito heap/native allocation profile ou GC forçado. O sample máximo pode ser inferior ao máximo transitório real; o SO registou o máximo lifetime separado.

Cinco restaurações entre processos demoraram de 4.16 s a 23.45 s, com tamanho dos estados diferente. Não é uma comparação de performance controlada com payload constante. A análise de persistência identifica os campos que cresceram, sem apagar históricos ou alterar recibos.

## Prioridades apoiadas por esta evidência

1. Medir e reduzir materialização/validação/regravação do estado em checkpoints e exportações, mantendo hashes e recuperação exatos.
2. Auditar a retenção do ledger e recibos confirmados; consolidar apenas com prova de idempotência e preservação da história necessária.
3. Investigar cópias/validações em deslocações, população e rendas com perfis CPU específicos. O tempo de parede dá localização, não causalidade exata de CPU.
4. Capturar perfis de heap/native em réplicas isoladas antes de chamar o crescimento de leak ou escolher uma reestruturação.

Nenhuma destas recomendações foi implementada na Fase 08. O desempenho/RAM de Android físico não foi medido.


## Provas de continuidade e perfil separado

| Prova | Estado | Âmbito |
|---|---|---|
| [prefix-equivalence.json](prefix-equivalence.json) | PASSED | 31 fronteiras históricas0–30, incluindo RNG e scheduler |
| [final60-readback.json](final60-readback.json) | PASSED | Restauração integral do fim60, sem avanço |
| [recovery-10-to-11.json](recovery-10-to-11.json) | PASSED | Checkpoint10 +24avanços de60min, comparação integral com11 |
| [recovery-50-to-51.json](recovery-50-to-51.json) | PASSED | Checkpoint50 +24avanços de60min, amostragem CPU separada |

O replay50→51 usa amostragem V8, enquanto10→11 não a usa. As datas/hardware dos complementos diferem do principal. Não são um par para medir degradação e não são somados à CPU de60dias.

Na janela separada, foram capturados 135328 samples, com 174227.33ms de duração amostrada. Atribuição heurística de self-time pelos frames:

| Categoria | Tempo amostrado ms | Fração da duração amostrada |
|---|---:|---:|
| property.housing.construction | 55667.65 | 31.95% |
| runtime.other | 29337.78 | 16.84% |
| population.other | 22785.95 | 13.08% |
| transport.persons.localcargo | 18239.86 | 10.47% |
| scheduler | 12659.29 | 7.27% |
| resolver | 7485.46 | 4.30% |
| runtime.gc | 7467.43 | 4.29% |
| development.skills.personality | 5996.40 | 3.44% |
| population.brains | 3159.37 | 1.81% |
| validation | 2103.40 | 1.21% |

Frames de validação de propriedades e cópia justificam investigação dirigida, preservando validação de transações. A categoria é amostragem, não CPU exclusiva medida de todos os motores durante os60dias. Perfil bruto e contagens antes/depois estão em recovery-50-to-51.json e no .cpuprofile correspondente.

## CTS — controlo curto opcional

Estado PASSED. Este ensaio separado não ativou CTS no principal e não repetiu60dias. 36 workers, 30 medidos, 6 aquecimentos e 20 comparações de tratamento/controlo, com 0 divergências registadas.

| Espera máxima ms | Modo | N | Mediana CPU ms | Overhead CPU pareado mediano | Intenções reutilizadas medianas | Bytes escritos medianos |
|---:|---|---:|---:|---:|---:|---:|
| 0 | original | 5 | 728.36 | 0.00% | 0 | 0 |
| 0 | memory | 5 | 873.58 | 0.62% | 0 | 0 |
| 0 | both | 5 | 980.00 | 31.73% | 0 | 0 |
| 16 | original | 5 | 578.24 | 0.00% | 0 | 0 |
| 16 | memory | 5 | 723.63 | 12.07% | 0 | 0 |
| 16 | both | 5 | 853.17 | 46.77% | 0 | 80615 |

As diferenças relativas são pareadas por repetição antes da mediana. Concorrência/ruído e os resultados desfavoráveis foram conservados. O driver força persistMinimumCostMs=0 para exercer I/O, distinto do padrão0,05ms; não se generaliza esta política nem se certifica ganho. Ver cts-control-summary.json e rawWorkerIndex.
