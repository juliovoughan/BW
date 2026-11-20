# Reconciliação histórica das viagens — Fase 11

Os números **308.729 (Fase 10)** e **279.598 (Fase 11)** contam **trechos pessoais aceites pelo resolvedor**, não pedidos rejeitados, trajetos completos de ida e volta, cidadãos ou provas de partida física já realizada. `mobility.travel` cria um registo `in-transit`, com progresso inicial zero, e só então incrementa `journeysStarted`. Uma cotação ou tentativa rejeitada não incrementa o contador. A chegada e o cancelamento têm contadores separados.

A redução observada é de **29.131 trechos aceites (9,4357834865%)**. As regras e trajetórias das duas fases diferem; não há intervenção controlada que permita atribuir toda a diferença à consolidação de compras.

## Reconciliação dos endpoints confirmados

| Cenário | Trechos aceites | Chegadas | Cancelamentos | Saldo em curso | Registos `in-transit` lidos | Tarefas pessoais pendentes |
|---|---:|---:|---:|---:|---:|---:|
| F10, 3.000/30 dias | 308.729 | 307.910 | 12 | 807 | 807 | 807 |
| F11, 3.000/30 dias | 279.598 | 279.457 | 12 | 129 | 129 | 129 |
| F11, 3.000/60 dias | 558.715 | 558.607 | 12 | 96 | 96 | 96 |

Em todos os casos, `aceites − chegadas − cancelamentos = registos em curso`. Não há tarefa pessoal pendente sem viagem em curso, viagem em curso sem tarefa pessoal ou tarefa pessoal com `dueAt < now` nos três endpoints. A verificação foi feita por leitura seletiva dos subtrees `world.mobility` e `scheduler`, com checksum do manifesto/páginas, slot e epoch exatos; o manifesto de progresso permaneceu byte a byte intacto. Não foi instanciada uma simulação nem hidratado outro mundo.

## O saldo em curso não é uma contagem de NPCs presos

- **F10/30 dias:** as 807 viagens em curso tinham sido aceites no próprio minuto do snapshot; tempo decorrido e progresso registado eram zero. ETA/tarefa seguinte ficavam de 1 a 10 minutos adiante. Nenhuma tinha atraso registado.
- **F11/30 dias:** 127 das 129 não tinham progresso registado; duas já tinham progresso positivo, somando 4.776,929 metros confirmados. O tempo decorrido máximo era de 30 minutos; ETA/tarefa seguinte ficavam de 1 a 9 minutos adiante. Nenhuma tinha atraso registado.
- **F11/60 dias:** 94 das 96 não tinham progresso registado; duas tinham progresso positivo, com o mesmo total de 4.776,929 metros. ETA/tarefa seguinte ficavam de 1 a 9 minutos adiante. Nenhuma tinha atraso registado.

São estados no instante final, não uma distribuição histórica de todos os trechos. Os 3.000 registos canónicos guardam apenas a viagem mais recente de cada cidadão; não contêm as centenas de milhares de viagens anteriores. Nos registos mais recentes, não foram encontrados trechos de distância zero ou chegadas prematuras. A API de rotas permite distância zero com duração mínima de um minuto; por isso essa propriedade do subconjunto retido não prova que todos os trechos históricos tiveram distância positiva.

Não há teto universal de espera garantido: fechos podem reagendar repetidamente uma ETA através de `mobility.delay`. Os intervalos acima descrevem o próximo agendamento/ETA existente naquele snapshot; não prometem chegada física dentro desse prazo se o ambiente mudar.

## Cancelar antes de se mover é permitido e ocorreu

O ramo `mobility.cancel` exige uma viagem em curso e `command.at === world.time`; não exige tempo decorrido positivo nem progresso. Um cancelamento no minuto de aceitação é válido. Morte ou saída da cidade podem cancelar viagens pelo motor existente, mas a causa individual dos 12 cancelamentos não foi atribuída por este levantamento.

Na F11/30 dias, a telemetria cobriu as 720 horas, com contadores observados exatamente iguais aos canónicos em todas elas. Os **12 cancelamentos eram de trechos `shop`, com soma do tempo decorrido zero e soma do progresso registado zero**. Como os intervalos são não negativos e o tempo lógico não recua, os 12 foram cancelados no mesmo minuto em que foram aceites, antes de movimento decorrente desse trecho. Logo, é incorreto chamar os 279.598 registos a um número exato de partidas físicas.

Na F10/30 dias, a atribuição histórica por trecho é `null`. Sabemos que houve 12 cancelamentos aceites, mas não podemos quantificar os seus tempos ou movimentos individuais. Não é válido transferir o resultado dos 12 cancelamentos da F11 para a F10.

## Limites físicos e tempos disponíveis

As duas versões constroem `eta = startedAt + durationMinutes`, com duração inteira mínima de um minuto; o resolvedor recusa uma chegada antes da ETA. Isso estabelece um limite contratual para trechos concluídos, não para todos os aceites: viagens canceladas imediatamente podem consumir zero minutos e as em curso ainda não terminaram. Não foi observado incumprimento destas condições nos registos retidos.

A F11/30 dias permite somar a telemetria histórica: **1.201.786 minutos-cidadão até às 279.457 chegadas**, média **4,300433 minutos por chegada**; **85.612.441,751 metros** de rotas concluídas. São tempos somados de agentes que viajam em paralelo e incluem eventuais pausas; não são minutos do relógio da cidade ou medição isolada de caminhada.

Nos trechos aceites, o total planeado foi de 1.202.175 minutos e 85.666.447,658 metros. **Estes totais não devem ser igualados aos de chegada:** incluem trechos ainda em curso e cancelados, enquanto os tempos de chegada podem incluir atraso/execução posterior. Há ainda **360 minutos de extensões de ETA registadas na terminação**. Esse campo agrega cancelamentos e chegadas e mede extensão agendada; não prova que todos esses minutos foram efetivamente aguardados. Não existe discriminação histórica suficiente para transformar os 360 em tempo físico de espera exato.

Para F11/60 dias, a mesma telemetria cobre 1.440 horas sem divergência de contadores: 2.440.018 minutos-cidadão até chegadas e 173.769.484,342 metros de rotas concluídas, com 360 minutos de extensões agendadas nas terminações. O cenário de 60 dias inclui o prefixo de 30 e não constitui uma segunda trajetória independente.

A F10/30 dias não conserva telemetria completa de duração/distância/atrasos por trecho. Não podemos calcular quanto tempo físico de viagem a F11 poupou relativamente à F10 a partir de 308.729 e 279.598, nem afirmar igualdade exata entre tempo observado e planeado para todo o histórico.

## Uma compra consolidada ainda pode ter dois trechos físicos

Na F11/30 dias houve 98.640 trechos `shop`: 98.346 classificados como procura alimentar dedicada, 198 com `foodStop` consolidado e 96 de outras origens. A classificação usa a origem da proposta aceite; lojas também podem ser locais de trabalho ou formação. Um stop consolidado é o trecho até à loja; uma continuação posterior para casa/trabalho produz outro `mobility.travel` e outro incremento. Assim, **198 stops não são 198 idas-e-voltas completas nem uma contagem exata de trechos evitados**. Não há base para atribuir a eles, isoladamente, os 29.131 trechos a menos.

## Fontes e reprodução

- Dados estruturados deste levantamento: [travel-historical-reconciliation.json](travel-historical-reconciliation.json).
- Fonte executada da leitura seletiva: [travel-historical-reconciliation-source.mts](travel-historical-reconciliation-source.mts), sem mudanças ao runtime.
- Métricas originais: [travel-consolidation.json](measurements/travel-consolidation.json) e [endurance.json](measurements/endurance.json).
- Contratos históricos confirmados por `git show a1161e9:packages/core/src/mobility/index.ts` e `git show 081b39a:packages/core/src/mobility/index.ts`; construção das rotas em `packages/core/src/mobility/routes.ts` e observação em `tools/audit/phase11-observer.ts`.

| Cenário | Runtime | Slot confirmado | Commit do checkpoint | Hash portátil completo |
|---|---|---|---|---|
| phase10/30 dias | `062c94cc835bb4a49b3025abc2bd3efa44977db0bb5a096bdfe624b8240aded7` | `b30-418e4613-a55d-46d5-806c-2438894fa8f1` | `ce6c598c1fc9b961d6edeace8c0b980ab8188f97b3839ba9f9acb03ceb0dd2e4` | `f1bdd2260b2a9d55543a666cae2103802097ae7fd029aa2ccfb0d4d716469a3a` |
| phase11/30 dias | `268c841aae6edb884a8ccbde6eb09ab8794fab2442e3aa63cb45fc73357a8f58` | `b30-d114131f-3ecf-4549-94ea-3bec749248ff` | `4c8115c13218011e7a8c41d9d0c2f45d6a00ecae3c59ec296d9b868cec31fbe6` | `2ba7dbf34e3c4a4ed66a754da4d73a97acde36d7440907d565535aac47aca2a0` |
| phase11/60 dias | `268c841aae6edb884a8ccbde6eb09ab8794fab2442e3aa63cb45fc73357a8f58` | `b60-e631800b-f7c7-4bd0-b269-131422c483f6` | `1fb20637e496723468dcca46a26698b612208f0691dc035ccb1b3206df91f4bc` | `0dc5b0c745d4f515fac22fd40f0c119f0b291787b1f4e483e0d573808b21d985` |
