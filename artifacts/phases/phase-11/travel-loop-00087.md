# Ciclo de viagens do cidadão npc-00087

Na amostra de 100 habitantes da Fase 11, este cidadão executou **26 idas ao mercado e 26 regressos a casa em 208 minutos**, das 17h35 às 21h03. Somou 13,44 km em 52 pernas distintas, todas aceites, com movimento e chegada. O observador seguiu propostas, decisões e posições ao repetir os checkpoints do dia 2 ao dia 3. Ambos os modos reproduziram o hash portátil do seu checkpoint esperado. [Trajetória Fase 11](travel-sample-verified.json) · [Decisões e orçamento](travel-loop-phase11-budget.json) · [Mesmo cidadão na Fase 10](travel-loop-phase10.json)

| Hora | Local | Decisão observada |
| --- | --- | --- |
| 17h35 | Casa | O cérebro escolheu uma refeição essencial na residência, onde havia pão na despensa. A provisão preventiva substituiu a ação por uma ida à loja. |
| 17h39 | Loja | Havia 49 pães aproveitáveis. A avaliação fez zero compras, com orçamento de 2.562 cêntimos perante preço de 183. A decisão de refeição gerou o regresso a casa. |
| 17h43 | Casa | O pão continuava disponível. A provisão preventiva voltou a substituir a refeição pela ida à loja. |
| 20h59 | Loja | Ainda havia 46 pães utilizáveis. A avaliação conservou o mesmo orçamento. A 26.ª volta a casa foi confirmada. |
| 21h03 | Casa | A loja fechara às 21h. A engine iniciou a refeição da despensa, consumida às 21h23. |

O orçamento cobria a compra nas 26 visitas. O plano no balcão conhecia as 40 unidades de nutrição já guardadas na despensa. Para calcular quantas porções adicionais seriam aproveitadas, usou a validade do lote mais antigo. No primeiro balcão restavam 801 minutos de validade. Depois dos 21 minutos de margem de refeição, a previsão de consumo era cerca de 44,9 unidades de nutrição. Descontadas as 40 já possuídas, a fórmula autorizava zero pães adicionais. As 26 visitas tiveram o mesmo resultado. Enquanto a loja permitia chegar, o ramo remoto continuava a recomendar abastecimento para depois do fecho. A decisão de comer em casa e o planeamento de comprar mais acabaram por alternar. [Previsão e seleção](../../../packages/simulation/src/food/provisioning.ts#L135) · [Estimativa de aproveitamento](../../../packages/simulation/src/food/strategy.ts#L55) · [Prioridade aplicada](../../../packages/simulation/src/population/engine.ts#L485)

O mesmo cidadão fez uma ida à mesma loja às 17h35 na Fase 10. A despensa estava vazia nessa trajetória. Comprou pão às 17h39 e consumiu uma porção às 18h00, sem a sequência de regressos. Na Fase 11 não houve falha do ARP durante o ciclo. O caso mostra um conflito entre a refeição acessível no presente e a provisão antecipada. Falta medir a frequência na série de 3.000 habitantes. A instrumentação da auditoria não alterou decisões. [Fase 10, horas e decisões](travel-loop-phase10.json) · [Ferramenta de leitura](../../../tools/audit/phase11-travel-loop.mts)
