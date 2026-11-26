# Replays de checkpoints da Fase 11

O ensaio de cada caso restaura a mesma fronteira histórica da seed `phase06-endurance-v1` em dois processos. O controlo preserva `phase11` e verifica os bytes e o SHA-256 do save restaurado. A candidata carrega a fronteira com migração explícita para `phase12`. O save resultante tem outro hash porque persiste as intenções e o novo workload. Ambos verificam integridade, conservação e erros do Event Bus após 24 horas lógicas. [Script de replay](../../../tools/audit/phase12-checkpoint-replay.ts)

## Ciclo casa–mercado em Forest

O checkpoint de 100 residentes foi confirmado no minuto 3.300, às 07h, no dia 2. O SHA-256 original é `4facb30c957a2e813eccb4ec91ba580005f796d8ac251cba6fda8322534edcf2`. O cidadão `npc-00087` começou a janela com fome 68,94, sem pão transportado e com dois pães válidos na despensa. O ciclo de 52 pernas tinha ocorrido numa versão anterior ao complemento da Fase 11. [Reprodução original](../followups/phase-11-food-lots/loop-comparison.json)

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
