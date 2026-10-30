# Benchmarks medidos

Execução: 2026-10-30T14:01:07.656Z. Node v24.19.0, linux/x64; CPU AMD EPYC 9V45 96-Core Processor, 3 CPUs lógicas visíveis, 9.73 GiB RAM visível. O container pode ter quotas inferiores.

Comando: `npm run benchmark -- --minutes 1440 --step 60 --populations 100,300,1000,3000,10000`. Seed: `blackwater-benchmark-v1`. Cada passo representa 60 minutos lógicos; cada cenário avança 1440 minutos.

| NPCs | Criação ms | Simulação ms | Média/passo ms | p95 ms | Máximo ms | Save JSON ms | Carregar/validar ms | Save MiB | Heap processo MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 6.39 | 185.34 | 7.72 | 13.51 | 23.21 | 1.86 | 2.64 | 0.25 | 19.09 |
| 300 | 5.82 | 329.34 | 13.72 | 21.01 | 30.22 | 4.52 | 4.76 | 0.73 | 46.50 |
| 1000 | 17.29 | 995.66 | 41.48 | 65.10 | 83.38 | 13.42 | 18.17 | 2.39 | 52.05 |
| 3000 | 31.42 | 3183.43 | 132.64 | 201.53 | 249.48 | 37.56 | 47.23 | 7.10 | 199.48 |
| 10000 | 155.44 | 11806.32 | 491.93 | 764.93 | 987.90 | 194.47 | 214.77 | 23.47 | 209.23 |

Todos os cenários passaram validação de integridade e conservação de dinheiro. Dados completos, custos por motor, cérebros, decisões e transições estão em [artifacts/benchmarks.json](artifacts/benchmarks.json).

Uma execução por cenário, no mesmo processo, sem GC forçado ou aquecimento estatístico. O p95 usa amostras de passos lógicos. O heap inclui alocações pendentes de coleta de cenários anteriores; não representa consumo isolado de um mundo. Tempo de snapshot é separado no JSON; Save JSON inclui validação e serialização. Custos do scheduler são medições de parede e não entram no save determinístico.

Estes números são headless neste container; não medem PixiJS, GPU, IndexedDB, Android nem latência interativa. A geração usa moradias compartilhadas e fauna agregada. Não estabelecem capacidade em tempo real no telemóvel. Repetir com perfis reais em dispositivos Android é trabalho futuro.
