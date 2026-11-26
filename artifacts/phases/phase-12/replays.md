# Replays de checkpoints da Fase 11

O ensaio de cada caso restaura a mesma fronteira histórica da seed `phase06-endurance-v1` em dois processos. O controlo preserva `phase11` e verifica os bytes e o SHA-256 do save restaurado. A candidata carrega a fronteira com migração explícita para `phase12`. O save resultante tem outro hash porque persiste as intenções e o novo workload. Ambos verificam integridade, conservação e erros do Event Bus após 24 horas lógicas. [Script de replay](../../../tools/audit/phase12-checkpoint-replay.ts)

## Ciclo casa–mercado em Forest

O checkpoint de 100 residentes foi confirmado no minuto 3.300, às 07h, no dia 2. O SHA-256 original é `4facb30c957a2e813eccb4ec91ba580005f796d8ac251cba6fda8322534edcf2`. O cidadão `npc-00087` começou a janela com fome 68,94, sem pão transportado e com dois pães válidos na despensa. O ciclo de 52 pernas tinha ocorrido numa versão anterior ao complemento da Fase 11. [Reprodução original](../../followups/phase-11-food-lots/loop-comparison.json)

| Observação em 24 horas | Fase 11 | Fase 12 |
| --- | ---: | ---: |
| Maior sequência focal de pernas alternadas, com até 5 minutos entre chegada e partida | 1 | 1 |
| Chegadas físicas a casa ou ao mercado do cidadão focal | 2 | 2 |
| Consumo do cidadão focal, minutos lógicos | 3.380 e 3.955 | 3.381 e 3.964 |
| Única ida ao mercado, partida e compra | 3.955 e 3.959 | 3.965 e 3.970 |
| Leituras horárias de fome ≥90 em Forest | 0/360 | 0/360 |
| Percursos aceites na cidade durante a janela | 149 | 158 |
| Primeiro progresso positivo observado na cidade | 148 | 165 |

A refeição precedeu a única ida ao mercado em ambos os casos. A sequência máxima também foi de uma perna com tolerâncias de zero ou um minuto. A janela pode incluir primeiros progressos de percursos aceites antes do checkpoint, bem como percursos aceites nos últimos minutos que ainda aguardam o seu primeiro movimento. Estes contadores descrevem fronteiras distintas do movimento. [Registo Fase 11](replay-loop-phase11.json) · [Registo Fase 12](replay-loop-phase12.json)

## Falta de alimento em Wetland

A cidade tinha 3.000 habitantes no checkpoint de 07h do dia 7, minuto 10.500. Wetland mantinha 595 residentes por leitura horária, com 158 em fome ≥90 e sem alimento próprio utilizável no início da janela. A origem comum é o save de 86.280.914 bytes com SHA-256 `e21a3f5aa39cabcca639a36a0e8329665d892b07560221af268dda1e0105822b`. As duas trajetórias passaram as verificações de integridade e conservação nos respetivos estados finais. [Registo Fase 11](replay-wetland-phase11.json) · [Registo Fase 12](replay-wetland-phase12.json)

| Observação em 24 horas | Fase 11 | Fase 12 |
| --- | ---: | ---: |
| Leituras horárias com fome ≥90 em Wetland | 1.106/14.280 · 7,75% | 737/14.280 · 5,16% |
| Leituras horárias com fome ≥90 e compra suspensa por stock | 1.106 | 725 |
| Leituras horárias com fome ≥90 e alimento próprio válido | 0 | 0 |
| Primeira leitura sem fome ≥90 | 15h do dia 7 | 13h do dia 7 |
| Residentes com fome ≥90 às 07h do dia 8 | 0/595 | 18/595 |
| Leituras com zero pão em stock utilizável 21 minutos depois | 1/24 | 17/24 |
| Primeiros progressos físicos na cidade | 12.966 | 13.522 |
| Percursos aceites na cidade | 12.668 | 12.965 |
| Percursos de compras aceites na cidade | 6.144 | 5.657 |
| Falhas acumuladas do ARP no fim, na cidade | 26.458 | 33.280 |

A Fase 12 reduziu as leituras críticas em 33,4%, com alívio inicial duas horas mais cedo. Aos 09h os dois percursos ainda tinham 158 cidadãos em fome crítica, apesar de já haver pão para venda. Às 16h da Fase 12 reapareceram 16 casos críticos. Às 17h o pão apto no mercado observado chegou a zero e manteve-se a zero nas leituras restantes. No desfecho, 15 dos 18 casos críticos mantinham uma compra suspensa por stock. A redução das pernas de compras coexistiu com mais 556 primeiros progressos físicos na cidade. Os resultados mostram escassez e atrasos em momentos diferentes da janela. O estado bruto da prateleira é uma observação do instrumento. [Série horária](replay-wetland-hourly.csv)

O cidadão focal `npc-00723` observou a falta de stock no minuto 10.532 na Fase 11 e no minuto 10.534 na Fase 12. A Fase 11 marcou retoma no minuto 10.892 e concluiu a primeira refeição no minuto 10.949. A Fase 12 conservou a mesma intenção entre as novas tentativas e concluiu a primeira refeição no minuto 10.793, 2h36 mais cedo. O primeiro regresso ao trabalho da Fase 12 chegou no minuto 10.564 e foi seguido por nova partida para o mercado no minuto 10.566, antes de o trabalho começar. Esta alternância trabalho–mercado é distinta do ciclo casa–mercado e mostra um custo da retoma curta quando o prazo coincide com a chegada ao trabalho. O cidadão teve 6 chegadas físicas no controlo e 9 na candidata. [Rastreio focal Fase 11](replay-wetland-phase11.json) · [Rastreio focal Fase 12](replay-wetland-phase12.json)

O executor contabilizou 5.062 reativações dirigidas por dependência e 11.256 verificações sociais que deixaram a suspensão intacta na cidade. Os valores contam ocorrências do executor e podem repetir pessoas. A ausência de acesso a stock remoto e a troca de mercado conhecido são verificadas em casos controlados. Os dois replays correram com outro ensaio em execução e os tempos brutos servem para registo, sem comparação de desempenho. [Regressões de runtime](../../../tests/action12-runtime.test.ts) · [Regressões de conhecimento](../../../tests/knowledge12.test.ts)

## Reprodução

O caminho `--directory` identifica um ensaio da Fase 11 com os blobs da fronteira histórica. `--output` deve apontar para um ficheiro novo. Os SHA-256 do runtime e do instrumento, parâmetros, resultados e tempos medidos estão nos JSON.

```sh
for blackwater_replay_mode in phase11 phase12; do
  node --import tsx tools/audit/phase12-checkpoint-replay.ts \
    --directory /workspace/blackwater11-runs/guarded-phase11-100 \
    --source-day 2 --region forest --actor npc-00087 --hours 24 \
    --workload "$blackwater_replay_mode" --output "/tmp/forest-$blackwater_replay_mode.json"
done
```

```sh
for blackwater_replay_mode in phase11 phase12; do
  NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase12-checkpoint-replay.ts \
    --directory /workspace/blackwater11-runs/phase11-guarded-3000-60d \
    --source-day 7 --region wetland --actor npc-00723 --hours 24 \
    --workload "$blackwater_replay_mode" --output "/tmp/wetland-$blackwater_replay_mode.json"
done
```
