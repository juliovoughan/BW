# Metodologia das medições da Fase 06

Este documento define os critérios de medição. A existência de uma ferramenta ou de um comando abaixo não significa que ele tenha sido executado: os resultados válidos estão nos JSON com `status: complete`, contagens de amostras e comandos efetivamente capturados. Tentativas falhadas e amostras desfavoráveis são preservadas.

## Duas épocas de hardware

O baseline histórico desta fase foi capturado num AMD EPYC 9V45. Depois da substituição do ambiente, o host passou a identificar-se como Intel Xeon Platinum 8573C. Ambos expunham uma quota de duas CPUs e Node v24.19.0, mas o mesmo workload do commit congelado passou a demorar mais no novo host. Não se calcula uma melhoria ou regressão de código comparando diretamente essas épocas.

`diagnostics/hardware-epoch-comparison.json` conserva os dados dos dois hosts e as três amostras de diagnóstico. Os hashes iniciais e finais coincidem. Essas amostras únicas explicam o problema de comparação; não constituem medianas repetidas nem uma prova geral de equivalência.

## Séries de desempenho

`tools/benchmark/phase06.ts` executa processos independentes para:

- `phase05-reference`: runtime congelado em `610913c`, mantendo o seu módulo original de conservação.
- `phase05-current`: workload legado com o código atual.
- `phase06-expanded`: workload novo, com produção, propriedade, construção e mobilidade. Esta carga é apresentada separadamente e não é tratada como uma otimização equivalente à Fase 05.

Cada processo aquece uma cidade descartável de 100 cidadãos durante 240 minutos lógicos e depois cria um mundo novo para medir. A seed padrão é `blackwater-benchmark-v1`; o período padrão é um dia, avançado em blocos de 60 minutos. Warmups da série são identificados e excluídos das estatísticas, mas conservados integralmente. A ordem das variantes roda entre as iterações.

O relatório inclui todas as amostras, tempos por bloco, mediana, mínimo, máximo, quartis, p95 dos blocos, CPU, eventos de GC, memória, tamanho do save e custos de snapshot, serialização, parsing e restauração. Séries com apenas uma amostra são ensaios de stress e equivalência; a sua mediana matemática não demonstra estabilidade estatística.

Os hashes da fonte são capturados antes e depois de cada processo e da série. O worker também regista os módulos efetivamente resolvidos. Amostras invalidadas por mudança da fonte permanecem como evidência e não entram nos resumos de desempenho. O input e o save final completos do legado devem coincidir com a referência; repetições do mesmo workload devem produzir os mesmos hashes.

`elapsedMs` soma exclusivamente as chamadas síncronas de avanço. O tempo de parede inclui também amostragem e cedência ao event loop. O tempo de CPU é do processo e pode incluir threads de GC/JIT. Os custos de save/load são apresentados separadamente da simulação.

As amostras de heap, memória externa e ArrayBuffers podem perder picos dentro de uma chamada síncrona. O máximo RSS do processo inclui inicialização, simulação e persistência; não representa apenas o estado vivo do mundo. As reservas do MemoryBudgetManager são estimativas de admissão, não alocações medidas nem um limite de RSS.

## Resistência e recuperação

`tools/benchmark/phase06-endurance.ts` executa continuamente e em prefixo/retoma, em processos separados, nas variantes hot e tiered quando solicitadas. A variante tiered usa os adapters reais de histórico frio, biografias warm, checkpoint e journal. O mundo ativo continua a executar as mesmas regras.

Há verificações diárias de integridade, dinheiro, bens, carga em trânsito, materiais reservados/incorporados e erros do Event Bus. Os relatórios incluem a população residente e total: emigrantes e mortes não são ocultados nem apresentados como residentes ativos constantes.

A verificação final calcula SHA-256 sobre o JSON portátil completo emitido em streaming, incluindo o histórico arquivado, RNG e scheduler. Não substitui o estado por um resumo de métricas e não mantém uma segunda cidade completa apenas para comparar. Contínuo, retoma e tiering devem produzir os mesmos bytes. Uma execução falhada mantém os relatórios parciais e o checkpoint durável; não é contabilizada como aprovação.

Os custos diários de validação e de I/O tornam os tempos destes ensaios diferentes dos benchmarks de avanço. Cenários mais curtos ou variantes não executadas devem ser identificados explicitamente no relatório final.

Nenhuma destas ferramentas força GC, aumenta o heap, utiliza renderização ou mede hardware Android real.

## Destinos dos relatórios

As novas ferramentas da Fase 06 escrevem, por padrão, em `artifacts/runs/phase-06` e recusam destinos dentro de uma fase cujo manifesto já esteja registado. Para reproduzir ferramentas antigas da Fase 04 (`phase04`, `phase04-endurance` e `compaction`), indicar sempre `--output artifacts/runs/...`: os seus defaults históricos ainda apontam para diretórios de evidências e não receberam esta proteção nesta execução.

A resistência final usa dois processos de simulação concorrentes, depois dos benchmarks isolados. Essa concorrência é registada em `endurance-concurrency.json`; tempos de resistência não devem ser apresentados como medições isoladas de desempenho.
