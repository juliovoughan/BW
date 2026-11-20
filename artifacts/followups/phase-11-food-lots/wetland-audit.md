# Wetland após a revisão dos lotes

O replay de `5c2f1ac` carregou o checkpoint da Fase 11 anterior às 07h do dia 7. Confirmou os **86.280.914 bytes** e o SHA-256 `e21a3f5aa39cabcca639a36a0e8329665d892b07560221af268dda1e0105822b`. Avançou 24 horas lógicas, com integridade, conservação e Event Bus verificados. O checkpoint de origem já incluía os efeitos económicos e os atrasos acumulados nos primeiros sete dias. Os dois modos da Fase 11 partem desse mesmo estado. A Fase 10 serve de referência histórica do mesmo período. [Replay e hashes](wetland-candidate.json) · [Séries históricas](wetland-historical.json) · [Comando e duração](wetland-candidate.command.json)

| Métrica das 07h do dia 7 às 07h do dia 8 | Fase 10 histórica | Fase 11 anterior | Fase 11 revista |
| --- | ---: | ---: | ---: |
| Observações horárias de residentes com fome ≥90 em Wetland | 1.715 / 14.280 | 3.792 / 14.280 | 3.792 / 14.280 |
| Residentes com fome ≥90 em Wetland às 07h finais | 61 / 595 | 158 / 595 | 158 / 595 |
| Pernas de viagem aceites na cidade na janela | 13.531 | 12.800 | 11.889 |

A incidência crítica da Fase 11 revista ficou em **26,55%** em Wetland. A contagem foi de 158 em cada observação horária. Os 158 observados na fronteira final estavam sem comida válida possuída, considerando inventário pessoal e despensa, com um prazo futuro de tentativa alimentar para a loja. Na cidade, a janela teve 911 pernas aceites a menos que a Fase 11 anterior. Esta diferença pertence ao replay de um dia a partir do checkpoint comum. [Censos e contadores horários](wetland-candidate.json)

## Stock, validade e decisão

A loja abriu no minuto 10500 com **265 pães válidos**, cujo prazo mais próximo era 55 horas adiante. Houve 265 compras de uma unidade na primeira hora. A reposição já tinha deixado **154 pães aptos até ao fim de uma refeição** no minuto 10620. As 196 notificações de `ITEM_UNAVAILABLE` no balcão ocorreram quando o stock alimentar estava fisicamente vazio. O desperdício cumulativo da região permaneceu em 522 unidades durante o dia. Os registos de perdas dos dias anteriores continuam incorporados no checkpoint. [Stock e observações na origem](wetland-candidate.json) · [Auditoria anterior da escassez](../../phases/phase-11/guarded-early-hunger.md)

| Chamadas ao filtro de repetição bloqueadas por memória de `ITEM_UNAVAILABLE` | Contagem |
| --- | ---: |
| Loja aberta, prateleira fisicamente vazia | 316 |
| Loja aberta, alimento apto até ao fim da refeição | 2.861 |
| Loja fechada, alimento apto até ao fim da refeição | 474 |
| Total | 3.651 |

As contagens medem chamadas. Um cidadão pode contribuir várias vezes. O observador leu o stock real separadamente do estado conhecido pelo agente. Nos 3.131 contextos de recuperação da região, as 1.214 opções de compra registadas tinham origem em observação no instante de cálculo. As 880 vendas aceites seguiram `DAILY`, somando 946 pães. Foram observadas 874 porções consumidas na região e 934 pernas de ida às compras aceites. A falta inicial de stock e o adiamento das tentativas posteriores continuam a ocorrer no mesmo dia, com papéis diferentes. [Contadores e definições](wetland-candidate.json) · [Instrumentação](../../../tools/audit/phase11-wetland-lots.mts)

O cidadão `npc-00723` chegou ao balcão sem stock no minuto 10532 e observou a falha. À abertura seguinte, minuto 11940, o mesmo mercado tinha **757 pães aptos para consumo**, com primeira expiração mais de 53 horas adiante. O prazo de repetição ainda era 11972. O replay confirma neste caso que a mudança da cobertura por lote não resolve o bloqueio posterior à reposição. A janela de novas tentativas após um stockout permanece um teste separado, preservando a cadência atual durante esta revisão. [Rastreio focal](wetland-candidate.json)
