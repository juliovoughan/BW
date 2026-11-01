# Benchmarks medidos

Execução: 2026-11-01T11:13:19.538Z. Node v24.19.0, linux/x64; CPU AMD EPYC 9V45 96-Core Processor, 3 CPUs lógicas visíveis, 9.73 GiB RAM visível. O container pode ter quotas inferiores.

Comando: `npm run benchmark -- --minutes 1440 --step 60 --populations 100,300,1000,3000,10000`. Seed: `blackwater-benchmark-v1`. Cada passo representa 60 minutos lógicos; cada cenário avança 1440 minutos.

| NPCs | Criação ms | Simulação ms | Média/passo ms | p95 ms | Máximo ms | Save JSON ms | Carregar/validar ms | Save MiB | Heap processo MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 12.25 | 395.10 | 16.46 | 24.56 | 47.14 | 4.38 | 5.96 | 0.47 | 21.71 |
| 300 | 10.94 | 844.83 | 35.20 | 51.47 | 62.01 | 11.08 | 26.09 | 1.31 | 49.45 |
| 1000 | 30.52 | 2423.70 | 100.98 | 133.94 | 163.00 | 29.78 | 65.76 | 4.24 | 69.95 |
| 3000 | 70.41 | 7969.91 | 332.08 | 468.59 | 541.95 | 92.99 | 161.26 | 12.54 | 309.87 |
| 10000 | 269.53 | 31822.72 | 1325.94 | 1664.36 | 2394.99 | 417.23 | 670.49 | 41.32 | 572.36 |

Todos os cenários passaram validação de integridade e conservação de dinheiro. Dados completos, custos por motor, cérebros, decisões e transições estão em [artifacts/benchmarks.json](artifacts/benchmarks.json).

Uma execução por cenário, no mesmo processo, sem GC forçado ou aquecimento estatístico. O p95 usa amostras de passos lógicos. O heap inclui alocações pendentes de coleta de cenários anteriores; não representa consumo isolado de um mundo. Tempo de snapshot é separado no JSON; Save JSON inclui validação e serialização. Custos do scheduler são medições de parede e não entram no save determinístico.

Estes números são headless neste container; não medem PixiJS, GPU, IndexedDB, Android nem latência interativa. A geração usa moradias compartilhadas e fauna agregada. Não estabelecem capacidade em tempo real no telemóvel. Repetir com perfis reais em dispositivos Android é trabalho futuro.

## Desenvolvimento das personagens e custo observado

A carga desta fase inclui personalidade, competências, reputação coletiva, produção e processamento de evidências. O cenário de 10.000 cidadãos processou 150.381 evidências e terminou sem fila pendente; o save ocupa 41,32 MiB. O heap medido de 572,36 MiB inclui o processo e cenários anteriores, sem GC forçado.

A consulta por ID do scheduler substituiu a cópia/ordenação da fila completa nos caminhos frequentes de desenvolvimento. A captura imediatamente anterior à otimização está integralmente em `artifacts/phases/phase-03/attempt-02`; a [comparação](artifacts/phases/phase-03/optimization-comparison.json) conserva ambas as medições:

| NPCs | Antes ms | Depois ms | Redução observada |
| ---: | ---: | ---: | ---: |
| 100 | 387,48 | 395,10 | −1,97% |
| 300 | 891,53 | 844,83 | 5,24% |
| 1.000 | 3.169,66 | 2.423,70 | 23,53% |
| 3.000 | 13.373,76 | 7.969,91 | 40,41% |
| 10.000 | 85.486,32 | 31.822,72 | 62,77% |

É uma medição por versão, não uma estimativa estatística. Contadores da população, desenvolvimento, cérebros, tamanhos dos saves e contagens de tarefas executadas permaneceram iguais nos cinco cenários. O ensaio de oito dias com 300 cidadãos produziu o mesmo SHA256 antes/depois e entre execução contínua e save/load: `22a90666e172479fb110eeebb8d51756fcb4fce92cc511e5ce1e0953ba2b85a1`.

O maior passo de uma hora lógica ainda custou 541,95 ms com 3.000 cidadãos e 2.394,99 ms com 10.000. Isso justifica perfilar no navegador e considerar execução em worker antes de prometer fluidez em telemóveis. O crescimento persistente de recibos/transações também precisa de compactação segura para sessões longas; nenhuma dessas limitações foi escondida por apagar histórico.
