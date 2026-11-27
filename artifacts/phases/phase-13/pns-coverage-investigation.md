# Previsão alimentar no balcão

Na Fase 12, o PNS calculava a necessidade até à próxima oportunidade plausível de compra. O pedido para a fila conservava o alvo e a prioridade. No balcão, o contrato recebia esses campos e voltava a orçamentar a compra com uma necessidade diária por omissão. Um plano gerado para um intervalo curto podia assim levar mais comida do que o défice que o originara. [Investigação da Fase 12](../phase-12/early-hunger.md) · [Planeamento alimentar](../../../packages/simulation/src/food/provisioning.ts) · [Contrato de compra](../../../packages/simulation/src/actions/buy-food.ts)

A Fase 13 revalida os pedidos qualitativos do PNS quando chegam ao balcão. O cálculo consulta o horário comercial, o turno e o intervalo plausível de sono. Usa a fome atual e a cobertura de lotes possuídos, com disponibilidade temporal da despensa. O mesmo cálculo de necessidade e validade é chamado na criação do pedido e no checkout. Uma compra futura, mesmo com quantidade indicada, fica fora da cobertura até uma transferência confirmada. A quantidade, o preço, o stock e o orçamento continuam sob validação no balcão. [Cálculo partilhado](../../../packages/simulation/src/food/provisioning-forecast.ts) · [Cobertura física FEFO](../../../packages/simulation/src/food/coverage.ts)

| Teste controlado | Resultado |
| --- | --- |
| Mesmo balcão, preço de escassez de 300 cents, mesmo saldo, stock e fome, janela curta | Três pães com a referência diária e um pão com o défice revalidado. Uma só transferência e um só débito pela compra de um pão. |
| Janela que requer três pães, zero possuídos, pedido futuro de dois em fila | A cotação mantém três pães. Depois de uma transferência real de um pão para o ator, a cotação diminui para dois. |
| Um pão já adquirido cobre integralmente uma janela curta | O contrato indica ausência de necessidade. Saldo e alimento próprio permanecem iguais. |
| Alteração real do turno entre avaliações | O horizonte da compra e a quantidade prevista mudam ao revalidar. |
| Pedido do PNS executado pelo scheduler na Fase 13 | A compra confirmou um pão por 300 cents e deixou um pão no inventário do residente. |

O ramo corretivo é explícito para a Fase 13. Os pedidos com quantidade explícita preservam os limites definidos pelo emissor. No planeamento antecipado, uma refeição com consumo já preparado no mesmo conjunto de comandos desconta uma unidade do próprio lote. No checkout, os lotes já refletem comandos confirmados, pelo que esse desconto adicional fica de fora. [Testes com resolvedor e contratos reais](../../../tests/action13-food.test.ts)

O Vitest confirmou 27 testes em cinco ficheiros. A seleção cobriu a Fase 13 e os percursos alimentares das Fases 10, 11 e 12. O ensaio populacional de três dias não inclui o pico do quarto dia observado na Fase 12.
