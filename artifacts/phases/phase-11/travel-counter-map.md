# Mapa semântico dos contadores de deslocação

Auditoria por leitura de código, sem executar mundos ou alterar regras. Referência atual: árvore de `081b39a`, com o runtime corrigido da Fase 11 `9b1f3f4`/`268c841aae6edb884a8ccbde6eb09ab8794fab2442e3aa63cb45fc73357a8f58`. Referência histórica: **`a1161e94b267242a3d9c437f4d8148edbb1cbec8`**, controlo mensal da Fase 10. Os números de linha históricos abaixo pertencem a esse commit, não à árvore atual.

## Unidade que o contador principal mede

`world.mobility.stats.journeysStarted` conta **pernas pessoais cuja partida foi confirmada por uma transação aceite**. Não conta intenções, avaliações de utilidade, cálculos de rota, ticks de progresso, notificações de posição ou chamadas ao scheduler. Uma partida confirmada ainda pode estar em trânsito, sofrer atraso ou ser cancelada; portanto, “iniciada” não significa “chegada concluída” nem prova que já houve deslocamento positivo antes do primeiro tick.

O contador não é, pelo seu tipo, exclusivo de NPCs: `MobilityEngine.travel` também aceita o jogador. Os ensaios headless sem comandos de viagem do jogador são um subconjunto. A caminhada normal do jogador segue outra API e não entra nesse contador.

```mermaid
flowchart TD
    A[Decisão com destino] --> B{É preciso deslocar?}
    B -->|Não| C[Ação no local; sem nova viagem]
    B -->|Sim| D[Consulta / planJourney; sem incremento]
    D -->|Sem rota ou elegibilidade| E[Espera, recuperação ou idle; sem partida]
    D -->|Proposta| F{World State Resolver}
    F -->|Rejeitada| G[Rollback; sem contador canónico]
    F -->|Aceite| H[journeysStarted +1; reserva e in-transit]
    H --> I[Scheduler da mesma perna]
    I -->|Progresso| I
    I -->|Rota bloqueada| J[delay; delays +1, sem nova partida]
    J --> I
    I -->|Cancelamento aceite| K[journeysCancelled +1]
    I -->|Chegada aceite| L[journeysArrived +1]
```

## 1. Ciclo de vida: árvore atual e Fase 10 histórica

Os caminhos desta tabela começam na raiz do repositório. “Sem incremento” refere-se ao contador canónico de partidas pessoais, não necessariamente aos contadores de profiling.

| Etapa | Função e referência atual | Referência em `a1161e9` | Semântica e efeito nos contadores |
| --- | --- | --- | --- |
| Intenção / avaliação | `packages/simulation/src/population/engine.ts`, `updateCitizen`, linhas 431–490 | mesmo ficheiro, `updateCitizen`, antes do bloco de planeamento 475–508 | Escolhe uma ação e pode avaliar abastecimento. Ainda não é uma partida. `world.stats.decisions` é uma contagem geral de decisões, não de viagens. |
| Caminhar ou agir no lugar | `population/engine.ts`, `activityFor`, 648–674 | `population/engine.ts`, `activityFor`, 582–608 | A rotina comum só produz `walking` para um edifício a mais de 4 m. Um ator já no destino executa a ação local; não cria uma nova perna por esse ramo. |
| Consulta de rota | `packages/core/src/mobility/routes.ts`, `findMobilityRoute`, 33–63 | mesmo caminho/função, 33–63 | Consulta pura da rede/região, distância, duração, capacidade e custo. Não reserva capacidade, não atribui sequência definitivamente e não incrementa `journeysStarted`. |
| Proposta de viagem | `core/src/mobility/routes.ts`, `planJourney`, 124–145 | `core/src/mobility/routes.ts`, `planJourney`, 81–92 | Verifica ator, viagem/objeto já em curso, rota e fundos; devolve uma proposta `mobility.travel`, com ID e sequência previstos. Um resultado `ok` ainda precisa de confirmação. |
| Rotina transforma intenção em proposta | `population/engine.ts`, `updateCitizen`, 547–572 | `population/engine.ts`, 475–508 | Define o `purpose`, consulta a permissão do ARP e chama `planJourney`. Falha/negação leva a idle ou recuperação limitada, não a um incremento de partida. |
| Confirmação e partida | `packages/core/src/mobility/index.ts`, `MobilityDraft.apply`, 140–149 | mesmo caminho/função, 131–140 | Recalcula e compara o plano com rota/relógio/seq. atuais; paga tarifa, reserva capacidade, guarda a perna e incrementa **`journeysStarted` uma vez**. A expressão atual está na linha 148; a histórica, na 139. |
| Aceitação ou rollback | `packages/core/src/resolver.ts`, `StateResolver.resolve`, 298–326 | mesmo caminho/função, 294–319 | O draft é aplicado e confirmado antes de a proposta entrar em `accepted` e emitir eventos. Uma exceção ou conflito rejeita a proposta; o draft não altera os contadores do mundo. |
| Agendamento da perna | `packages/simulation/src/mobility/index.ts`, `schedulePerson`, 66–70; `install`, 14–28 | mesmas funções e linhas | Mantém uma tarefa por ator, `mobility:person:<id>`. A instalação no load retoma apenas registos em trânsito. Criar ou retomar a tarefa não é iniciar outra viagem. |
| Avanço / caminhada | `MobilityEngine.updatePerson`, 77–88; `MobilityDraft.apply('mobility.progress')`, `core/mobility/index.ts` 152–160 | `updatePerson`, 77–88; draft, 143–150 | Confirma posição e metros de progresso, liquida necessidades e pode emitir `entity.move`. Não incrementa partidas nem chegadas. Uma perna longa pode gerar várias atualizações. |
| Bloqueio / espera | `MobilityEngine.updatePerson`, 81–84; draft `mobility.delay`, 201–213 | `updatePerson`, 81–84; draft, 189–201 | Prolonga ETA e pausa/progresso da **mesma** perna. Incrementa `mobility.stats.delays`, partilhado com carga, e acumula minutos no registo. Não cria nova perna e não incrementa `journeysStarted`. |
| Acordar / reconsiderar agendamento | `MobilityEngine.wakeTravellers`, 100–107 | mesmas linhas | Uma mudança ambiental/fecho antecipa a tarefa existente. Não substitui automaticamente a rota nem o ID da viagem. |
| Cancelamento | draft `mobility.cancel`, `core/mobility/index.ts` 162–168 | mesmo ramo, 153–158 | Só aceita uma perna ativa; liberta capacidade e incrementa **`journeysCancelled` uma vez**, linhas 165/156. Morte e saída da cidade podem solicitar esse cancelamento (`simulation/mobility/index.ts` 36–44, 79–80). |
| Chegada | draft `mobility.arrive`, ramo person, `core/mobility/index.ts` 192–198 | mesmo ramo, 180–185 | Exige perna ativa, ETA vencida e rota acessível; liberta capacidade, marca arrived, move ao destino, torna a rotina idle e incrementa **`journeysArrived` uma vez**, linhas 195/183. Não incrementa partidas. |
| Uma nova decisão depois de terminar | `core/mobility/routes.ts` 128; `population/engine.ts` 547–554 | `routes.ts` 85; `population/engine.ts` 475–490 | Outra perna pode ser proposta depois de a anterior chegar/cancelar. Só uma nova confirmação incrementa partidas. Uma rota recalculada e descartada não incrementa. |

O runtime atual conserva os três pontos de incremento pessoal da Fase 10. A Fase 11 acrescenta metadados e continuação de paragem, mas não redefine partida como chamada de planeador.

### Ausência de replaneamento automático da rota em trânsito

O percurso em `PersonJourney.route` é o plano confirmado. O ramo ambiental observado **atrasa** a perna e reagenda o seu processamento. Não existe um comando de “replaneamento” que incremente o total a cada atualização. Uma mudança de plano que resulte em cancelamento e posterior nova partida produz, legitimamente, um cancelamento e outra partida.

### Distância zero: limite da definição

Em ambas as versões, `findMobilityRoute` permite uma rota local com distância zero e duração mínima de um minuto (`routes.ts` 36–38). `planJourney` não acrescenta um limite positivo de distância. Assim, um cliente da API pública pode confirmar uma perna de zero metros. A rotina comum e a paragem alimentar têm guardas de proximidade; esta possibilidade da API **não demonstra** que os totais mensais estejam inflacionados por viagens nulas. A frequência exige evidência dos registos de origem/destino/distância, separada desta leitura estática.

## 2. Inventário canónico completo em MobilityState

Definição atual: `packages/core/src/mobility/model.ts` 15–33; inicialização: `mobility/initialize.ts` 17–20. Na Fase 10: `mobility/model.ts` 11–30. Todos os stats começam em zero. São dados persistentes do mundo, ao contrário dos contadores de profiling.

| Campo | Unidade e ponto de alteração atual | O que não mede |
| --- | --- | --- |
| `stats.journeysStarted` | Pernas pessoais aceites; draft linha 148 | Não são intenções, destinos únicos, pessoas únicas ou passeios completos com várias pernas. |
| `stats.journeysArrived` | Terminações pessoais por chegada; linha 195 | Não são todas as atualizações `entity.moved` nem todas as partidas. |
| `stats.journeysCancelled` | Terminações pessoais por cancelamento; linha 165 | Não são propostas recusadas antes da partida nem simples atrasos. |
| `stats.shipmentsStarted` | Cargas regionais aceites; linha 181 | Não são pessoas. |
| `stats.shipmentsDelivered` | Cargas regionais concluídas; linha 191 | Não são chegadas pessoais. |
| `stats.goodsDelivered` | Unidades de bens efetivamente recebidas; linha 191 | Não é número de cargas; com perecibilidade, pode ser inferior à carga inicialmente enviada. |
| `stats.feesCents` | Soma das tarifas cobradas na confirmação pessoal e regional; linhas 148 e 181 | Não é distância, tempo, número de viagens ou tarifa apenas de NPCs. |
| `stats.delays` | Número de comandos de atraso aceites, pessoais **ou** de carga; linha 213 | Não é o número de viagens distintas atrasadas nem o total de minutos. A mesma perna pode ser atrasada várias vezes. |
| `nextSequence` | Sequência partilhada por novas pernas pessoais e cargas regionais; linhas 148 e 181 | Não pode ser usada como contador de deslocações pessoais. |
| `linkLoads[linkId]` | Reserva atual de capacidade, `reserve`, linhas 108–110 | Não é tráfego cumulativo; sobe na partida e desce na chegada/cancelamento. |

O registo `journeys[actorId]` guarda a **última perna do ator**, incluindo estado terminal, e é sobrescrito numa partida posterior. O commit que materializa esse mapa está em `core/mobility/index.ts` 228–232; na Fase 10, 216–220. O número de chaves não é o total histórico de viagens. O registo retém `id/sequence`, propósito, origem/destino, rota, início, ETA, progresso, pausa, atraso e estado. Não existe um ledger histórico completo de todas as pernas pessoais nesse mapa.

Os validadores verificam unicidade das sequências ainda retidas, consistência das cargas e `arrived + cancelled <= started` (`core/mobility/index.ts` 78–86). Essa desigualdade não é uma medição de distância. O saldo `started − arrived − cancelled` deve ser interpretado como partidas ainda sem terminação contabilizada no período/estado considerado, observando os limites iniciais do recorte.

## 3. Pontos de entrada adicionais

| Caminho | Referência atual | Interpretação |
| --- | --- | --- |
| API de mobilidade | `packages/simulation/src/mobility/index.ts`, `travel`, 48–52; `command`, 61–64 | Consulta e depois resolve atomicamente. Pode ser usada por jogador ou NPC; só o resultado aceite chega ao contador. |
| Ambições / formação | `packages/simulation/src/autonomy/actions.ts`, `travel`, 51–65 | Com mobilidade ativa, usa `planJourney` e o resolvedor: `shop` para um destino de mercado, `training` para outros destinos. O `started` do resultado desta ação é um booleano operacional, não outro incremento canónico. O fallback de worlds antigos sem mobilidade apenas agenda `walking`. |
| Recuperação (ARP) | `packages/simulation/src/recovery/actions.ts`, `executeRecoveryRoute`/`approach`, 43–70 | Esperar por objeto, viagem ou rotina já em curso não inicia perna. Aproximar um alvo pode devolver comandos de mobilidade. `RecoveryEngine.executions++` (`recovery/engine.ts` 193–217) conta execução de opções, inclusive espera/falha; não é contador de partidas. |
| Movimento direto | `packages/core/src/resolver.ts`, `Draft.apply('entity.move')`, 98–104 | Move posição e emite `entity.moved`, sem incrementar os três stats pessoais. Recusa movimento direto que tente violar a posse da posição por uma viagem ativa. Um comando aceite pode ter destino igual à origem. |
| Caminhada normal do jogador | `packages/simulation/src/runtime.ts`, `movePlayer`, 344–360; chamada da UI em `apps/game/src/main.ts` 63 | Calcula percurso, avança tempo e aplica um `entity.move`. Não cria `PersonJourney`. A rota de colisões está em `simulation/src/navigation.ts`, `findWalkingRoute`, 36–85. Na Fase 10, `movePlayer` está em `runtime.ts` 328–344. |
| Caminhada antiga de rotina | `population/engine.ts` 369–376; fallback de autonomia 61–65 | Em worlds sem mobilidade ativa, uma conclusão/interrupção de `walking` pode usar movimento direto. Os workloads urbanos auditados utilizam a mobilidade persistente; não se devem somar estes eventos ao ledger de pernas. |

`world.stats` não possui um contador de passos, metros ou viagens (`packages/core/src/model.ts` 54–58; na Fase 10, linha 56). `decisions` é geral: a população incrementa-o por decisões devidas, não por viagem (`population/engine.ts` 285–291). Uma simples escolha de utilidade não prova uma partida.

## 4. Consolidação alimentar da Fase 11

O planeador `planFoodTripStop` (`packages/simulation/src/food/trips.ts` 34–51) tenta anexar uma paragem a uma decisão atual de trabalho/casa. A consulta verifica conhecimento, urgência, horário, percurso e prazo; pode falhar sem qualquer viagem. O cálculo de desvio está em `core/mobility/routes.ts` 96–121. Não é um novo sistema de contagem de deslocações.

1. A primeira perna aceite vai até à loja, com `purpose: 'shop'` e `foodStop`. Incrementa `journeysStarted` uma vez.
2. A chegada incrementa `journeysArrived`. A compra continua a precisar de uma transação física válida.
3. Depois do minuto de serviço, `pendingFoodTripStop` e `resumeFoodTripStop` verificam o estado e o destino atuais (`food/trips.ts` 55–80).
4. Se for necessário e válido, a segunda perna é proposta e confirmada normalmente, com `purpose: 'work'` ou `'home'`: **outro** incremento de `journeysStarted`.
5. Se a loja já coincide com o destino final dentro do alcance, a cadeia pode terminar sem segunda perna. Cancelamento, mudança de emprego, bloqueio ou prazo vencido podem impedir continuação.

Uma “compra consolidada” pode, portanto, corresponder a **duas pernas físicas**. Não se divide o contador canónico por dois, nem se soma o número de planos consolidados ao total de pernas.

### Contadores operacionais de conveniência

São inicializados em `packages/simulation/src/food/household-provision.ts`, `createHouseholdFoodMetrics`, 7–13. Não fazem parte do ledger canónico de mobilidade; o observador deve confrontá-los com partidas aceites quando fizer essa atribuição.

| Campo | Incremento / significado exato |
| --- | --- |
| `tripCalls`, `tripMs` | Uma chamada a `planFoodTripStop` e seu tempo, `population/engine.ts` 495–499. Pode acontecer sem uma partida real, inclusive quando uma intenção de trabalho volta a ser considerada no próprio local. Não é o número de cotações gerais de rota nem de viagens. |
| `deferredForWork` | Desvio não admitido, partida efetiva de trabalho reconhecida e fome <90; o abastecimento é adiado, linhas 500–503. Não comprova chegada ao trabalho. |
| `consolidatedStarted` | Ramo que escolheu a primeira perna do desvio, linha 521. A confirmação física continua a passar pelo resolvedor exterior. |
| `detourMetres`, `detourMinutes` | Soma do **extra previsto** face à rota direta dos planos iniciados, linhas 522–523. Não são todas as distâncias percorridas nem custos realizados de todas as viagens. |
| `consolidatedCompleted` | Na saída da loja, houve compra no instante da chegada e o destino já foi alcançado **ou existe plano viável para a continuação**, linhas 505–509. **Não comprova a chegada final da segunda perna.** |
| `consolidatedAbandoned` | O teste anterior falhou na saída da loja, linha 510. Não equivale a `journeysCancelled`: a primeira perna pode ter chegado normalmente. |
| `pendingStopRecords` | Consulta do observador em `tools/audit/phase11-observer.ts` 45–52,83: conta qualquer último `journey.foodStop` retido. Não filtra estado, prazo ou elegibilidade; pode incluir metadados antigos. Não é, por si, o número de continuações atualmente executáveis. |

Estes incrementos operacionais de `updateCitizen` ocorrem durante a preparação da proposta, antes da chamada exterior ao resolvedor. Num erro/rejeição, não têm a garantia de rollback dos stats canónicos. A análise dos ensaios concluídos usa dados na cadeia confirmada e cobertura por notificações aceites; não redefine esses contadores como canónicos.

## 5. Observador da Fase 11 e relatórios

O observador está em `tools/audit/phase11-observer.ts`, `attachPhase11Observer`, 96–178. Só observa `world.changed` publicados depois da aceitação. Mantém deduplicação por sequência/ator para partidas e terminações (100–105,143–157); uma notificação que menciona vários atores não é multiplicada sem validar a perna de cada ator. Ao retomar, não conta a partida antiga de uma perna já em curso como nova, mas pode observar a sua terminação.

| Campo observado | Definição |
| --- | --- |
| `byPurpose[purpose].started/arrived/cancelled` | Eventos aceites de cada propósito, linhas 114–133. Propósito é uma etiqueta da perna, não prova de compra, trabalho prestado ou objetivo concluído. |
| `plannedMeters/plannedMinutes` | Soma das cotações das pernas **iniciadas**, linha 116. Inclui pernas ainda em curso e futuras canceladas. |
| `arrivedMeters` | Distância total da rota das pernas chegadas, linha 127. |
| `recordedCancelledMeters` | Progresso canónico já registado ao cancelar, linha 130; não uma estimativa de deslocamento não confirmado entre ticks. |
| `elapsedMinutesToArrive/Cancel` | Tempo lógico entre início e a terminação observada, linhas 128,131; pode incluir espera. |
| `scheduledDelayMinutesAtTermination` | Soma de atrasos registados das pernas que terminaram, linha 133. Atrasos de pernas ainda abertas não entram neste total de terminações. |
| `feesCents` por propósito | Tarifa da rota pessoal iniciada, linha 117. Distingue-se de `mobility.stats.feesCents`, que também contém cargas. |
| `dedicatedFoodStarts` | Perna `shop`, sem `foodStop`, cuja origem do evento é `population` ou `recovery`, linhas 118–121. Não são todas as viagens `shop` nem todas as chamadas de abastecimento. |
| `consolidatedShopStarts` | Primeira perna `shop` que possui `foodStop`, linha 119. A continuação conta no propósito `work`/`home`. |
| `otherOrUnknownShopStarts` | Outras origens `shop`, linha 121; podem existir destinos de trabalho/formação que também são mercados. |
| `canonical` por intervalo | Diferença dos três stats persistentes desde a observação anterior, linhas 164–166. |
| `observed` / `exactCountCoverage` | Soma das notificações atribuídas e comparação com cada delta canónico, linhas 167–173. Cobertura exata é uma prova de reconciliação do intervalo, não prova de que a rotina é eficiente. |

O relatório `tools/report/phase11.py`, `travel_summary`, 32–63, calcula `CanonicalPersonalTravel` pela diferença entre os stats da hora inicial e da fronteira final. Soma atribuições apenas em horas confirmadas, informa cobertura e discrepâncias e mantém total canónico distinto do total atribuído. `paired`, 90–103, compara partidas apenas quando as fronteiras lógicas coincidem.

O controlo **mensal histórico da Fase 10 não tem atribuição por propósito**. Os stats canónicos continuam comparáveis segundo a sua definição comum; não é possível reconstruir retroativamente todas as viagens exclusivas de comida a partir do mapa que só conserva a última perna de cada ator. O par pequeno reexecutado com o observador é outra prova e deve ficar identificado pelo seu horizonte e população.

## 6. Contadores próximos que não se devem somar às pernas pessoais

| Domínio / campo | Referência atual | Unidade / exclusão |
| --- | --- | --- |
| Observador geral `travelEntries` | `tools/audit/phase08-observer.ts` 186–190 | Transições observadas para `walking` por ator acompanhado, incluindo mudança de início da atividade. Não é contador de todas as pernas aceites da população; uma atualização da atividade também pode produzir nova transição observacional. |
| Scheduler `scheduled`, `executed`, `cancelled`, `rescheduled`, `byKind.*.count` | `packages/core/src/scheduler.ts` 155–169,295–306,409,440–445 | Operações/ticks de tarefas. Uma perna pode executar muitos ticks e vários reagendamentos. O cancelamento de tarefa não é automaticamente cancelamento de viagem. |
| Movimentos / `entity.moved` | `packages/core/src/resolver.ts` 98–104; `MobilityDraft` 159,196 | Eventos de posição. Progresso, chegada, retorno de migração e caminhada direta podem emiti-los. Não são partidas nem necessariamente metros positivos. |
| Recuperação `executions`, checks, retries | `simulation/src/recovery/engine.ts` 193–217; `recovery/actions.ts` 50–70 | Tentativas de executar opções ou espera; podem não criar viagem. |
| Decisões de rotina / autonomia | `population/engine.ts` 285–291; `autonomy/engine.ts` 175 | Atualizações/decisões de vários tipos. Não equivalem a intenção de deslocação nem a perna aceite. |
| Migração `demography.stats.departures`, `outsideArrivals`, `returns`, `completedTrips` | `packages/core/src/demography/model.ts` 8–12,28–32; `demography/resolver.ts` 187–232 | Ledger separado de grupos de atores para fora/retorno/imigração. `completedTrips` conta fichas de viagem do grupo; partidas/retornos contam atores. A chegada pode mover diretamente a posição (215) sem incrementar `mobility.journeysArrived`. |
| Carga regional `mobility.shipments*`, `goodsDelivered` | `core/mobility/index.ts` 170–191 | Unidades/cargas entre estabelecimentos. Usa a mesma sequência/capacidade e alguns stats de custo/atraso, mas não os três contadores pessoais. |
| Comércio exterior `transport.stats.ordersPlaced/ordersDelivered/imported/exported/feesCents/delays` | `packages/core/src/transport/model.ts` 19–24; `transport/index.ts` 127–143 | Encomendas e unidades de mercadorias, num ledger distinto. Não são viagens de cidadãos, apesar dos nomes de rota/chegada/atraso. |

## 7. Conclusões permitidas por esta leitura

- Não existe, nos pontos de incremento inspecionados, uma soma de cada avaliação do planeador ou de cada tick de caminhada ao contador canónico de partidas.
- O nome correto para o indicador comparado é **pernas pessoais iniciadas/confirmadas**, acompanhado de chegadas, cancelamentos e pernas ainda sem terminação no recorte. Não é “saídas completas para ir às compras”, “pessoas que viajaram” ou “metros caminhados”.
- A redução de partidas entre trajetórias não demonstra que toda a diferença foi causada pelas paragens consolidadas. Compras em lote, fome, horários, regresso a casa, emprego e demais decisões também podem alterar as pernas efetivamente iniciadas.
- Este mapa descreve semântica e pontos de escrita. Não mede a frequência de viagens curtas/nulas, loops comportamentais, motivos de recusa de cada chamada ou a eficiência de cada saída. Essas conclusões exigem o ledger/observação da execução, sem alterar os pesos ou as regras para produzir um resultado desejado.

## Reprodução da leitura histórica

```sh
git show a1161e9:packages/core/src/mobility/routes.ts | nl -ba
git show a1161e9:packages/core/src/mobility/index.ts | nl -ba
git show a1161e9:packages/simulation/src/mobility/index.ts | nl -ba
git show a1161e9:packages/simulation/src/population/engine.ts | nl -ba
git show a1161e9:packages/simulation/src/runtime.ts | nl -ba
```

Nenhum comando deste levantamento executa a simulação ou altera os seus dados. Os intervalos de linha servem para localizar o ramo completo; os incrementos exatos estão identificados acima.
