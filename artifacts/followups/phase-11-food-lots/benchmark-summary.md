# Benchmark de lotes alimentares

Cada linha parte do checkpoint confirmado no dia 2 às 07h do ensaio guardado da Fase 11. Um processo Node carrega o seu próprio cenário e executa 30 avanços de 60 minutos. O dia 3 inclui o vencimento dos lotes iniciais. A seed é `phase06-endurance-v1`. As duas revisões leem o mesmo slot, conferem a assinatura da origem e validam integridade, conservação e ausência de erros nos eventos no final. Os saves são exportados em fluxo para calcular bytes e SHA-256, sem escrever outro payload no disco.

O baseline usa o commit `c2f753a`, runtime `268c841a…f58`. O processo contabiliza CPU dos avanços, com carga, hashes e censos medidos à parte. O RSS de processo inclui essas operações e o profiler. O custo específico da expiração vem do tempo de parede do motor agendado. A estimativa de FEFO usa amostras V8 inclusivas em `FoodShelfLifeDraft.take` e `earliestOwnedFood`. Essas amostras cobrem seleção e débito, e tempos pequenos têm elevada dispersão. O planeador de cobertura é medido numa categoria separada.

## Comparação curta

Todos os pares completos têm o mesmo hash portátil no ponto de partida, horizonte, seed e configuração de processo. As execuções correram em Node v24.19.0, com quota de dois CPUs, heap limitado a 5.120 MiB e cgroup de 8 GiB. O processador observado neste ensaio foi Intel Xeon Platinum 8573C. Uma trajetória por combinação, com profiler e possível concorrência do ambiente, permite descrever os resultados observados. A comparação mensal histórica ocorreu noutro processador.

| Habitantes | CPU de avanço, s | Parede de avanço, s | RSS máximo de processo, MiB | Save final, bytes | Lotes ativos no final | Lotes por despensa residente, média |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 4,62 → 5,73 | 3,08 → 4,80 | 191,0 → 203,8 | 1.321.956 → 1.324.881 | 78 → 80 | 0,000 → 0,000 |
| 300 | 11,80 → 17,31 | 9,10 → 27,54 | 301,4 → 308,5 | 4.067.034 → 4.058.537 | 157 → 158 | 0,000 → 0,000 |
| 1.000 | 47,79 → 49,81 | 41,63 → 51,23 | 571,2 → 524,1 | 15.117.095 → 15.093.011 | 518 → 572 | 0,055 → 0,051 |
| 3.000 | 253,81 → 356,17 | 252,33 → 355,50 | 1.065,3 → 1.049,8 | 48.995.225 → 49.585.682 | 273 → 625 | 0,034 → 0,112 |

As colunas mostram o baseline e a revisão do complemento. O RSS é um pico de processo em MiB. Os ficheiros incluem também picos de heap e RSS na fronteira horária.

| Habitantes | Expiração, ms de parede | FEFO, ms estimados em amostras | Lotes por loja, média | Unidades por lote no inventário, média | Despensa mediana / p95 / máximo |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 2,34 → 3,89 | 4,86 → 4,82 | 3,20 → 3,40 | 4,96 → 4,89 | 0 / 0 / 0 → 0 / 0 / 0 |
| 300 | 9,35 → 48,46 | 19,93 → 94,05 | 7,20 → 6,80 | 6,40 → 6,42 | 0 / 0 / 0 → 0 / 0 / 0 |
| 1.000 | 5,01 → 5,39 | 41,55 → 62,18 | 9,40 → 8,40 | 5,30 → 4,86 | 0 / 1 / 1 → 0 / 1 / 1 |
| 3.000 | 9,94 → 12,59 | 214,58 → 281,74 | 4,60 → 4,20 | 5,40 → 2,71 | 0 / 0 / 1 → 0 / 1 / 3 |

| Habitantes | Unidades expiradas durante o avanço | Pernas de viagem aceites | Falhas ARP | Fome ≥90 no instante final |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 154 → 154 | 257 → 208 | 2 → 4 | 15 → 15 |
| 300 | 213 → 210 | 976 → 870 | 40 → 33 | 55 → 55 |
| 1.000 | 441 → 486 | 3.744 → 3.078 | 25 → 2 | 195 → 195 |
| 3.000 | 502 → 490 | 13.071 → 12.451 | 1.628 → 2.420 | 601 → 681 |

A revisão candidata do benchmark é `5c2f1acb`, runtime `a5196a83b7ba826e739bdd5853ce76bb300a403f496672dbe7747e51efe0e8c4`.

Nos 3.000 habitantes, a CPU dos avanços subiu **40,3%**, o RSS máximo caiu **1,5%** e o save cresceu **1,2%**. Os bytes do componente alimentar passaram de **35.779 a 52.750**. A versão `1` da representação de lotes é a mesma nos oito ensaios. Os lotes ativos cresceram de 273 a 625, com mais lotes em despensas e menor quantidade média por lote. A trajetória também fez 620 pernas a menos e registou 792 falhas de ARP a mais. Esse conjunto de diferenças impõe trabalho diferente ao runtime. O ensaio mede o custo total observado, sem atribuir a diferença à estrutura de lotes ou a um ramo específico do planeador.

Na mesma comparação de 3.000, as seleções FEFO apareceram em **144 e 185 amostras** de pilha no baseline e na candidata. Os tempos de parede do motor de expiração incluem a aplicação das transações. A amostragem atribuiu 1,44 s e 2,72 s de pilhas ao planeamento alimentar. As categorias amostradas são inclusivas e podem sobrepor-se. Os 102 s adicionais de CPU dos avanços não podem ser explicados somando estes tempos amostrados.

Os 3.000 habitantes terminaram às 13h com **595 de 595 residentes de Wetland** em fome crítica nas duas versões. A diferença global de 601 para 681 surgiu fora de Wetland nesse instante. Os lotes expirados passaram de 502 a 490 no intervalo. O trecho herda as reservas, a economia e as decisões do checkpoint antigo do dia 2. Serve para aferir continuação e custos com os mesmos dados de entrada. O ensaio de 30 dias, iniciado do dia zero, mede noutra escala os efeitos em fome, desperdício e viagens.

### Identidade dos estados

Os oito avanços passaram nas verificações de integridade e conservação. Cada par confirmou o mesmo SHA-256 de entrada, a partir dos minutos 3.300 a 5.100. Os estados de saída divergem de acordo com as novas decisões. Os hashes completos constam dos JSON.

| Habitantes | Entrada comum | Saída do baseline | Saída da candidata |
| ---: | --- | --- | --- |
| 100 | `4facb30c…cf2` | `abe32ddf…cf0` | `65cc5886…a04` |
| 300 | `59b1bab9…a8c` | `92edf2f8…44d` | `6e069459…b4e` |
| 1.000 | `27114fe8…1fe` | `6cb6d7f8…417` | `fff0bfb1…6a3` |
| 3.000 | `3b715c50…881` | `1c75b87f…32d` | `b777e56e…9d6` |

- [Antes 100](benchmark-before-100.json) · [Depois 100](benchmark-after-100.json)
- [Antes 300](benchmark-before-300.json) · [Depois 300](benchmark-after-300.json)
- [Antes 1.000](benchmark-before-1000.json) · [Depois 1.000](benchmark-after-1000.json)
- [Antes 3.000](benchmark-before-3000.json) · [Depois 3.000](benchmark-after-3000.json)

## Reproduzir

Executar o mesmo driver a partir de cada revisão. Para a referência, criar uma worktree de `c2f753a` e levar apenas o driver de benchmark, que carrega o código da própria worktree. A opção `--output` exige um novo ficheiro e o programa não escreve nos diretórios de checkpoint. [Driver](../../../tools/audit/phase11-lot-benchmark.mts)

```sh
export NODE_OPTIONS='--max-old-space-size=5120'
node --import tsx tools/audit/phase11-lot-benchmark.mts \
  --directory /workspace/blackwater11-runs/guarded-phase11-100 \
  --day 2 --hours 30 --cpu-profile --output /tmp/phase11-lot-benchmark.json
```

Usar `guarded-phase11-300`, `guarded-phase11-1000` ou `phase11-guarded-3000-30d` para as outras populações no mesmo diretório `blackwater11-runs`.

## Denominadores da distribuição

Lotes ativos são lotes com validade estritamente superior à hora do censo, incluindo lotes em trânsito e em reservas de uso. O JSON distingue a quantidade física dos lotes válidos. A média de lotes por despensa residente inclui zeros quando a residência atual não tem compartimento ou está vazia. Os JSON também incluem medianas, p95, máximos, distribuição por compartimento existente, lotes pessoais, cada loja e valores de desperdício.
