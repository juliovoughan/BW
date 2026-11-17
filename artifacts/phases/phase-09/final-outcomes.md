# Fase 09 — resultados dos ensaios de população

O ensaio principal completou 30 dias a partir de 3.000 habitantes. Ao terminar, às 07h, a cidade tinha 2.999 residentes, 1.814 empregados e 2.041 pessoas com fome ≥90. No último ciclo diário, às 13h, apenas 31 dos 2.983 residentes presentes atingiam esse limiar. As 721 observações horárias mostram por que um único horário seria insuficiente para avaliar como vivem os cidadãos. [Série horária](run-data-final/hourly-needs.json) · [Série diária CSV](run-data-final/daily-metrics.csv)

| População inicial | Dias completos | Estado | CPU dos processos | Parede dos processos | Pico RSS | Bytes do save final |
| ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 1.000 | 1 | PASSED | 57,74 s | 65,79 s | 397.713.408 B | 8.408.275 |
| 3.000 | 30 | PASSED | 122,31 min | 115,81 min | 3.367.682.048 B | 234.013.691 |
| 10.000 | 1 | PASSED | 16,19 min | 15,66 min | 1.551.552.512 B | 86.307.015 |

Cada linha usa a seed `phase06-endurance-v1`, o workload `phase09`, ARP ativo e o runtime `49f494c`, fingerprint `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd`. Os ensaios decorreram em Node, com limite de heap de 5 GiB e CTS desligado. Os tempos incluem a instrumentação, a persistência e a validação dos respetivos processos. Os 30 dias abrangem cinco invocações nos dias 13 e 16 de novembro de 2026. A soma do tempo de parede exclui o intervalo em que o ambiente esteve parado. Os ensaios de um dia terminam antes da crise alimentar observada no percurso longo. [Configurações, tentativas e hashes](run-data-final/endurance.json)

## Alimentação, economia e recuperação

A cidade produziu 164.622 unidades de alimento e consumiu 162.723. No dia 30 produziu 6.170 e consumiu 5.941. Havia 11.520 pães no retalho às 07h do fim do ensaio. A distribuição da fome a essa hora variava de 9 residentes em estado crítico na costa a 600 na floresta. O maior valor entre os 30 checkpoints diários foi de 2.171/2.872 no dia 14. No dia 30, a fome média variou entre 45,88 às 13h e 89,79 às 07h do fim do período.

| Região no dia 30, 07h | Residentes | Fome ≥90 | Pães no mercado regional |
| --- | ---: | ---: | ---: |
| Costa | 628 | 9 | 1.639 |
| Floresta | 604 | 600 | 2.665 |
| Centro urbano | 576 | 251 | 2.017 |
| Zona húmida | 595 | 591 | 2.641 |
| Ilha | 596 | 590 | 2.558 |

A existência de stock em todas as regiões exclui falta total de pão no retalho naquele instante. Determinar a origem da privação de cada pessoa exige conhecer o seu acesso físico, caixa, horários e decisões anteriores. A diferença entre 07h e 13h também não informa quanto tempo cada cidadão permaneceu com fome. O estado regional provém da última linha de `audit09/43b93103-27ca-4dee-8975-049a8d488928/hourly.jsonl` e os stocks provêm de `attempts/43b93103-27ca-4dee-8975-049a8d488928/block-0000030.json` no diretório do ensaio principal.

O ARP registou 158.778 falhas, 194.465 avaliações de planos, 67.261 conclusões e 76.928 reativações. A guarda filtrou 460.128 avaliações de tentativas. Medir quantas dessas avaliações teriam terminado numa compra falhada exige um controlo sobre o mesmo estado inicial. O planeador explorou 602.429 nós. Os contadores de ciclos e de interrupções pelo limite de nós ficaram em zero. O contador canónico de consumo inclui 155 notificações cuja atribuição individual o observador considerou ambígua. [Contadores diários de recuperação e consumo](run-data-final/daily-metrics.json)

## Custo e continuidade

O avanço dos 720 turnos horários consumiu 97,00 min de CPU. O tempo de parede por turno teve mediana de 3,82 s, p95 de 26,01 s e máximo de 104,64 s. Acumulando as janelas diárias instrumentadas, checkpoint consumiu 16,59 min de CPU e exportação com hash 5,45 min. Os maiores tempos de parede acumulados por tipo de tarefa foram 44,37 min nos lotes populacionais e 28,27 min na mobilidade de pessoas. Os lotes de recuperação ocuparam 6,10 min. Estes tempos incluem as chamadas feitas por cada tarefa e podem sobrepor-se aos tempos medidos dentro do resolvedor. O perfil descreve uma trajetória e a comparação de velocidade do ARP requer ensaios pareados. [Perfis por dia e por turno](run-data-final/performance.json)

O scheduler executou 1.353.283 tarefas. Ficaram 3.138 pendentes na última fronteira. As filas nos checkpoints variaram entre 3.010 e 3.144 e o pico observado dentro das invocações foi de 4.932. O pico de heap usado entre as amostras diárias foi de 1.978.161.920 B. O save cresceu de 13.403.579 B para 234.013.691 B. [Memória](run-data-final/memory.json) · [Persistência](run-data-final/persistence.json)

Os 31 checkpoints incluem o estado inicial. A última fronteira corresponde ao minuto 43.620 e à revisão 7.953.260. O SHA-256 integral é `537c7799e498445a8f90686bc95d202a985ca06ac29cac9108c30aecc245333f`. Os gráficos marcam as fronteiras de retoma entre processos. [Trajetória de 30 dias](run-data-final/trajectory-3000-e4f52a93-a3b9-4b7f-8fa1-1de29ab9f48a.svg) · [Replay dos dias 7–8](final-replay-07-08.json)

Para reproduzir a agregação a partir dos diretórios dos ensaios, executar na raiz do projeto e usar um diretório de saída novo.

```sh
python3 -B tools/report/phase09.py \
  --directory /workspace/blackwater09-runs/main-1000-final-1d \
  --directory /workspace/blackwater09-runs/main-3000-final-30d \
  --directory /workspace/blackwater09-runs/main-10000-final-1d \
  --output-directory artifacts/runs/phase09-results \
  --scenarios artifacts/phases/phase-09/scenarios-10-100-300.json
python3 -B tools/report/phase09-plots.py \
  --directory artifacts/runs/phase09-results \
  --output-directory artifacts/runs/phase09-results
```
