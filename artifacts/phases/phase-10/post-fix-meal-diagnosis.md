# Verificação da conclusão de refeições após a correção

Às 7h do sexto dia, a assinatura do conflito entre agendamentos caiu de **218 cidadãos para zero**. Os dois ensaios partiram do mesmo estado inicial, com 3.000 habitantes, workload `phase10`, seed `phase06-endurance-v1` e a mesma configuração. O hash do estado inicial é `aca47bd32fe4d1e6bd6c4fe5c53cfe052a781fae2eedd821f6d3d972cffd9d74`.

| Indicador no minuto lógico 9060 | Antes `97c073e` | Depois `a1161e9` |
|---|---:|---:|
| Cidadãos na atividade de refeição | 276 | 10 |
| Na atividade de refeição, com alimento no inventário pessoal | 218 | 0 |
| Com alimento pessoal e coincidência dos instantes do ARP e da população | 218 | 0 |
| Dos casos coincidentes, sem atualização da população havia pelo menos 8 horas | 218 | 0 |
| Dos casos coincidentes, com fome armazenada ≥90 | 138 | 0 |

O cruzamento usa componentes confirmados do checkpoint, verificados pelo armazenamento. O sinal é a coincidência da atualização do ARP com o início da refeição e dos dois instantes de decisão com o seu fim. Uma refeição recém-iniciada pode satisfazer esses critérios. As horas sem atualização da população ajudam a distinguir um atraso prolongado. A seleção considera somente alimento no inventário pessoal, e o resultado representa um instante da trajetória. [Antes](pre-fix-meal-diagnosis.json) · [Depois](post-fix-meal-diagnosis.json)

## Alcance da alteração por workload

A mesma reprodução isolada iniciou os dois workloads com fome 96, três unidades de pão e a mesma falha alimentar percebida. A revisão corrigida usa a proteção de conclusão de rotina no workload `phase10`. Nele, a população consumiu uma unidade no minuto 441, concluiu a recuperação e consumiu outra unidade no minuto 461. Restava uma unidade de pão e a fome era 18,87. Com `phase09`, o ARP ainda reiniciou a refeição nos minutos 441, 461, 481 e 501. Ao minuto 501, havia três unidades na posse, zero consumos e fome 96. Ambos os ensaios passaram as verificações de integridade e conservação.

O ensaio isolado confirma um defeito latente na rotina legada. A incidência na trajetória histórica da Fase 09 continua por medir. A comparação longa entre `phase09` e `phase10` abrange o provisionamento preditivo e a correção da conclusão de rotinas, pelo que o efeito isolado de cada alteração exige novas medições.

## Reprodução

O primeiro comando usa o checkout congelado `97c073e` para ler o checkpoint posterior e emitir a reprodução anterior em separado. Os demais usam a fonte corrigida e executam o mesmo caso isolado para cada workload. O ficheiro temporário altera apenas a opção do workload no script de prova.

```sh
run=/workspace/blackwater10-runs/final-phase10-3000-30d
script=/workspace/blackwater-engine/artifacts/phases/phase-10/pre-fix-meal-diagnosis.mjs
cd /workspace/blackwater-phase10-meal-prefreeze
node --import tsx "$script" "$run" 6

cd /workspace/blackwater-engine
node --import tsx "$script" "$run" 6
legacy_fixture=$(mktemp --suffix=.mjs)
sed "s/workload: 'phase10'/workload: 'phase09'/; s/Phase 10 world/Phase 09 world/" "$script" > "$legacy_fixture"
node --import tsx "$legacy_fixture" "$run" 6
```
