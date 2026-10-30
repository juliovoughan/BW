# Benchmarks medidos

Execução: 2026-10-30T18:00:58.297Z. Node v24.19.0, linux/x64; CPU AMD EPYC 9V45 96-Core Processor, 3 CPUs lógicas visíveis, 9.73 GiB RAM visível. O container pode ter quotas inferiores.

Comando: `npm run benchmark -- --minutes 1440 --step 60 --populations 100,300,1000,3000,10000`. Seed: `blackwater-benchmark-v1`. Cada passo representa 60 minutos lógicos; cada cenário avança 1440 minutos.

| NPCs | Criação ms | Simulação ms | Média/passo ms | p95 ms | Máximo ms | Save JSON ms | Carregar/validar ms | Save MiB | Heap processo MiB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 9.78 | 184.99 | 7.71 | 10.29 | 27.49 | 2.87 | 2.55 | 0.32 | 22.87 |
| 300 | 6.96 | 407.80 | 16.99 | 26.09 | 32.51 | 4.93 | 8.60 | 0.91 | 29.39 |
| 1000 | 18.54 | 1178.47 | 49.10 | 74.11 | 91.51 | 17.54 | 22.01 | 2.96 | 56.16 |
| 3000 | 57.04 | 4023.90 | 167.66 | 230.15 | 269.36 | 91.36 | 91.61 | 8.77 | 90.75 |
| 10000 | 225.04 | 17260.99 | 719.20 | 951.25 | 1218.36 | 188.75 | 363.94 | 29.00 | 259.36 |

Todos os cenários passaram validação de integridade e conservação de dinheiro. Dados completos, custos por motor, cérebros, decisões e transições estão em [artifacts/benchmarks.json](artifacts/benchmarks.json).

Uma execução por cenário, no mesmo processo, sem GC forçado ou aquecimento estatístico. O p95 usa amostras de passos lógicos. O heap inclui alocações pendentes de coleta de cenários anteriores; não representa consumo isolado de um mundo. Tempo de snapshot é separado no JSON; Save JSON inclui validação e serialização. Custos do scheduler são medições de parede e não entram no save determinístico.

Estes números são headless neste container; não medem PixiJS, GPU, IndexedDB, Android nem latência interativa. A geração usa moradias compartilhadas e fauna agregada. Não estabelecem capacidade em tempo real no telemóvel. Repetir com perfis reais em dispositivos Android é trabalho futuro.
