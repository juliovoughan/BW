# Auditoria de viagens da Fase 11

## Veredito

**PARCIALMENTE CONFIRMADA.** O contador `journeysStarted` conta pernas de viagem aceites e registadas como `in-transit`. O contador sobe na transação, antes do primeiro movimento no scheduler. Uma perna cancelada nesse intervalo já foi contabilizada. Opções, consultas de rota, planos descartados e propostas rejeitadas não entram no contador. [Mapa de contadores e linhas](travel-counter-map.md) · [Resolvedor de mobilidade](../../../packages/core/src/mobility/index.ts#L140)

**Sim, aproximadamente.** Os 308.729 registos da Fase 10 representam pernas aceites para deslocações pessoais. Destas, **307.910 chegaram** (99,73%), 12 foram canceladas e 807 foram aceites no próprio minuto do checkpoint final, ainda com zero movimento registado. O histórico guarda o último trajeto de cada cidadão. Por isso o número exato de primeiras deslocações físicas do mês não pode ser recuperado retrospectivamente. [Reconciliação histórica e checkpoints](travel-historical-reconciliation.md)

## Ciclo real de uma viagem

1. O PNS avalia lojas conhecidas e decide se precisa de se abastecer. O ARP pode avaliar outras opções depois de uma falha elegível. A própria comida disponível pode satisfazer a necessidade no local.
2. A população seleciona uma intenção. O planeador estima a distância, o prazo e a tarifa, e `planJourney` devolve um candidato `mobility.travel` quando as condições permitem. O candidato ainda está fora do estado mundial.
3. O resolvedor volta a cotar. Com a transação aceite, reserva capacidade, paga a tarifa quando existe, grava origem, destino, identificador, ETA e estado `in-transit`, e incrementa `journeysStarted`. A atividade do NPC passa a `walking`. A posição permanece na origem nesse minuto.
4. O evento confirmado dispara a tarefa `mobility.person`. No primeiro `mobility.progress` ou `mobility.arrive` com mudança de posição, o observador de diagnóstico regista o primeiro movimento da perna. Em pernas curtas, a primeira atualização materializada pode já ser a chegada.
5. Uma via bloqueada pode adiar a ETA do mesmo identificador. Uma chegada válida ou um cancelamento encerra a perna e incrementa o contador terminal correspondente. Uma segunda perna aceite após uma paragem ou depois de cancelar e mudar de destino tem seu próprio identificador.

O scheduler não possui uma operação que troque a rota de uma perna em curso. O caminho observado de fecho é atraso com a rota preservada. A confirmação de uma viagem é atómica, sem estado persistente separado de espera antes do início. [PNS](../../../packages/simulation/src/food/provisioning.ts#L123) · [Estimativa](../../../packages/core/src/mobility/routes.ts#L124) · [Scheduler](../../../packages/simulation/src/mobility/index.ts#L66) · [Inventário de métricas](travel-counter-map.md)

## Casos controlados

| Caso | Opções avaliadas | Rotas consultadas | Planos de perna | Agendadas | Primeira deslocação física | Contador antigo |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Oito mercados avaliados, um escolhido | 8 | 9 | 1 | 1 | 1 | 1 |
| Refeição da despensa com uma opção externa considerada | 1 | 0 | 0 | 0 | 0 | 0 |
| Intenção gerada e descartada antes de confirmar | 2 | 1 | 1 | 0 | 0 | 0 |
| Perna aceite e cancelada no mesmo minuto | 1 | 1 | 1 | 1 | 0 | 1 |
| Troca de plano antes de confirmar e um atraso durante a viagem | — | 2 | 2 | 1 | 1 | 1 |
| Cancelamento após primeiro movimento e nova perna para outro destino | — | 2 | 2 | 2 | 2 | 2 |
| Falha no balcão, só avaliação posterior | 5 opções do ARP | 1 | 0 | 0 | 0 | 0 |
| Falha no balcão, alternativa posterior escolhida e executada | 13 opções projetadas e 11 nós ARP | 2 estimativas de alternativas | 1 | 1 | 1 | 1 |
| Seis relações de confiança com pão | 0 pedidos sociais elegíveis | 0 | 0 | 0 | 0 | 0 |
| Ordem direta com origem e destino nas mesmas coordenadas | — | 1 | 1 | 1 | 0 | 1 |

As rotas nos casos controlados incluem as consultas explícitas de diagnóstico e, onde indicado, a cotação de um plano escolhido. Valores do ARP são projeções ou visitas a nós de avaliação, conforme indicado na linha. As linhas de stockout isolam o período após a chegada ao mercado inicial. Durante o teste de refeição em casa houve uma refeição real e nenhuma saída. Na troca antes do compromisso houve um único identificador aceite. A estrada bloqueada adiou esse identificador uma vez. No teste após o primeiro movimento houve duas pernas reais e um cancelamento. O caso de origem igual ao destino chegou ao mesmo ponto com deslocamento zero.

O ARP atual conhece ofertas e trabalho através de observação e crenças. As seis relações são reais. Não há ação de pedir comida a um contacto nem comércio do tipo restaurante no cenário. Variar a confiança nesses seis contactos deixou o contexto de recuperação igual. No teste de stockout, as estimativas dos dois mercados secundários e os 11 nós ARP não afetaram o contador até o scheduler escolher e confirmar uma perna de compra. [Oito casos e rastreios](travel-control-cases.json) · [Testes](../../../tests/phase11-travel-counter-audit.test.ts) · [Stockout e seis contactos](travel-social-audit.md)

## Verificação de 100 habitantes por 24 horas

Os dois ensaios restauraram o checkpoint do dia 2 e avançaram até às 07h do dia 3. As duas trajetórias reproduziram os hashes e bytes esperados dos seus checkpoints, com integridade e conservação. A medição independente acompanha o retorno do resolvedor e observa mudanças de posição sob a tarefa `mobility.person`. Cada identificador conta uma vez. A cobertura precisa do V8 mede chamadas de avaliação em paralelo, incluindo a nova cotação que o resolvedor faz para cada perna aceite.

| Contador na janela | Fase 10 | Fase 11 |
| --- | ---: | ---: |
| Avaliações de janela de mercado | 2.286 | 2.282 |
| Cálculos de rota pessoal e de carga | 392 | 414 |
| Chamadas de plano pessoal, incluindo nova cotação | 374 | 396 |
| Planos enviados ao resolvedor e aceites | 187 | 198 |
| Pernas novas com pelo menos um movimento físico | 179 | 190 |
| Pernas novas ainda sem movimento no limite da janela | 8 | 8 |
| Canceladas antes da primeira mudança de posição | 0 | 0 |
| Replaneamentos de rota em curso | 0 | 0 |
| Chegadas anteriores à janela, concluídas dentro dela | 7 | 7 |

A razão literal de pernas aceites para primeiras mudanças físicas dentro da janela foi **1,045** na Fase 10 e **1,042** na Fase 11. As oito pernas restantes em cada fase estavam válidas em trânsito e foram aceites no minuto final. Ao retirar as saídas desse minuto censurado, a razão é **1,000** nos dois ensaios. Sete pernas em trânsito trazidas de cada checkpoint terminaram dentro da janela e ficaram fora dessa razão. Tabular o primeiro movimento nesse scheduler evita misturar pernas nascidas antes da amostra ou movimentos diretos de outras origens. [Fase 10, dados e hash](travel-sample-phase10.json) · [Fase 11, dados e hash](travel-sample-verified.json) · [Ferramenta de reprodução](../../../tools/audit/phase11-travel-sample.mts)

## Cinco cidadãos com mais pernas na amostra da Fase 11

A escolha abaixo é uma proposta observada ao resolvedor. A leitura de alternativas é registada separadamente nos testes controlados e nos agregados de chamadas. A hora do primeiro movimento refere-se à atualização da posição materializada.

| Cidadão | Pernas aceites na janela | Escolha e compromisso | Primeiro movimento | Chegada |
| --- | ---: | --- | --- | --- |
| `npc-00087` | 52 | 17h35, mercado de Forest | 17h39 | 17h39 |
| `npc-00047` | 5 | 10h06, mercado de Forest | 10h14 | 10h14 |
| `npc-00091` | 5 | 09h04, casa em Town | 09h08 | 09h08 |
| `npc-00066` | 5 | 10h03, mercado de Town | 10h07 | 10h07 |
| `npc-00010` | 4 | 08h00, trabalho no setor de materiais | 08h15 | 08h22 |

Os registos incluem posição de origem e destino, proposta, aceitação, tarefa, posição atualizada e chegada. Na amostra de 100, `npc-00087` alternou 26 idas ao mercado e 26 voltas a casa de 17h35 a 21h03. Cada uma percorreu 258,55 metros e chegou. As 52 pernas correspondem a **26,3%** do contador da janela. A frequência observada é comportamento da simulação. O caso teve análise de decisões separada. [Rastreios individuais](travel-sample-verified.json) · [Ciclo casa–loja](travel-loop-00087.md)

## Impacto nos resultados da fase

A queda mensal de **308.729 para 279.598 (−9,4%)** permanece válida como comparação de pernas aceites. Nos 30 dias da Fase 11, houve 279.457 chegadas, 129 pernas em curso e 12 cancelamentos de loja no mesmo minuto da aceitação, com progresso registado zero. O histórico da Fase 10 não permite medir o movimento antes dos seus 12 cancelamentos. A métrica soma pernas, inclusive ida e volta e cada perna de uma paragem consolidada. Os relatórios devem chamar o contador de **pernas de deslocação aceites**. Os novos diagnósticos registam proposta, aceitação, primeiro movimento, chegada e cancelamento antes ou depois de movimento. O campo canónico e os relatórios históricos foram preservados. [Reconciliação](travel-historical-reconciliation.md) · [Relatório da fase](phase-summary.md)

A auditoria encontrou uma discrepância pequena de momento de contagem e um ciclo de deslocações reais na amostra. Para diagnosticar a frequência da fase, observar a ocorrência do ciclo de Forest em mais cidadãos e checkpoints. O diagnóstico de Wetland deve distinguir falhas reais de stock e reações posteriores de alternativas meramente avaliadas. Nenhuma regra económica ou de decisão foi alterada nesta auditoria.
