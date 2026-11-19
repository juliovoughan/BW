# Fase 11 — economia alimentar doméstica

## 1. Resumo executivo

A Fase 11 acrescenta um orçamento para compromissos reais, estratégias de compra com validade, registo de desperdício e paragens numa viagem que o residente já está a decidir. Mantém consumo de comida própria, a despensa privada de quatro porções e o comércio das 7h às 21h. O workload é opt-in. A rotação de lotes, as compras e as viagens passam pelas transações da engine. [Modelo e ativação](../../../docs/HOUSEHOLD_FOOD11.md)

O baseline passou 638 testes em 95 ficheiros, TypeScript, conteúdo e build. O primeiro conjunto de ensaios integrados passou 22 testes focados e a suíte operacional corrigida passou **664 testes em 100 ficheiros**, TypeScript, conteúdo e build. Os pilotos de 10, 100, 300 e 1.000 habitantes completaram três dias. O controlo de 100 habitantes na nova instrumentação reproduziu exatamente o hash final `4ccdee3139ab7f021fcf00e1dc0fce6b5c2cb650a2790227a490ac6c72efe43e` da Fase 10. A comparação mensal usa o controlo final de 3.000 habitantes da Fase 10 e uma nova execução a partir das mesmas condições iniciais. [Baseline](baseline.json) · [Suíte final](final-verified.stdout.log) · [Pilotos](pilot/endurance.json) · [Prova de estado inicial](matched-initial-state.json) · [Retoma](continuation.md)

## 2. Orçamento doméstico

O plano usa despesas recorrentes, renda e atrasados conhecidos, e tarifa de percurso essencial quando cotada. Mantém salário provável como previsão e isola dinheiro disponível para comida. No teste integrado, o residente pôde pagar 200 cêntimos por pão e conservar 900 cêntimos para renda e uma conta. Com todo o saldo comprometido, o cidadão manteve o saldo e registou uma falha de abastecimento de nível 5. [Teste de orçamento](../../../tests/phase11-budget.test.ts) · [Interação no runtime](../../../tests/phase11-integration.test.ts) · [Distribuição nos pilotos](pilot/budgets.json)

## 3. Estratégias

O FPS avalia quatro candidatos limitados. Num teste, pouco dinheiro ou uma visita rápida favoreceu `DAILY`. Uma deslocação suficientemente dispendiosa favoreceu `SHORT` com stock, fundos e validade suficientes. A capacidade real impede cobertura semanal no cenário atual. A avaliação `WEEKLY` e `EXTENDED` passa em testes com espaço e prazo compatíveis. Nos pilotos o comportamento observado foi `DAILY`. `PREPARED_MEALS` e `HYBRID` aguardam comércio ao público de refeições prontas. O efeito do rendimento exige distinguir o dinheiro atual, o trabalho e as obrigações. [Estratégias observadas](pilot/strategies.json) · [Teste controlado de escolha](../../../tests/phase11-strategy.test.ts)

No primeiro ensaio de 3.000 habitantes, comprar diariamente levou frequentemente a três porções por visita, esgotando todo o pão do retalho antes da primeira expiração. A revisão corretiva limita o lote ao défice próximo quando o preço observado é pelo menos 25% superior à referência do produto. As compras em maior quantidade continuam disponíveis com cotação, stock, orçamento e validade compatíveis. [Diagnóstico e balanço](early-stockout-diagnosis.md) · [Teste antes da correção](stock-guard-before.stdout.log) · [Teste corrigido](stock-guard-verified.stdout.log)

## 4. Validade e desperdício

Foi validado o uso da porção que expira primeiro, incluindo duas fontes de inventário, e a impossibilidade de receber nutrição se a porção expirar no minuto de conclusão. Um teste confirma rollback de quantidade, lotes e idade ao rejeitar uma transação. Outro preserva a validade num transporte regional real restaurado de um save. No piloto de 100 habitantes, expiraram 135 unidades de pão, com valor contabilístico total de 27.780 cêntimos. A classificação `DAILY` abrange apenas lotes comprados com a estratégia registada. [Registo de perecibilidade](pilot/perishability.json) · [Testes de transações](../../../tests/phase11-expiry.test.ts)

## 5. Viagens

Os dois pilotos de 100 habitantes completaram três dias na mesma seed. As viagens pessoais confirmadas passaram de 484 para 451, uma redução de 6,8%. No par instrumentado inicial, as partidas exclusivas de abastecimento passaram de 155 para 130. Com a correção da compra a preço elevado, o par repetido ficou em 484→486 viagens totais e 155→153 partidas exclusivas. O observador confirmou todas as partidas, chegadas e cancelamentos face ao ledger canónico. Nenhum piloto gerou uma paragem consolidada válida nesse cenário. Um teste integrado com a loja no percurso confirmou uma primeira perna, a compra e a continuação real para o trabalho. Os limites rejeitaram um percurso excessivo e um prazo impossível. Os relatórios consolidam pernas físicas, conservam a contagem da viagem canónica e identificam avaliações sem cobertura exata do observador. [Séries iniciais de viagem](small-comparison/travel-consolidation.json) · [Pilotos corrigidos](guarded-pilots/travel-consolidation.json) · [Testes de percurso](../../../tests/phase11-trips.test.ts)

Nos seis dias da primeira tentativa, a maioria das avaliações de paragem ocorreu durante o trabalho. As 17 paragens iniciadas surgiram em intervalos que terminavam às 8h ou 9h. O cenário inicial aceitava geometricamente 1.325 dos 1.835 trajetos de ida ao trabalho quando cotados à hora do turno. Cerca de 77,7% das viagens de regresso à residência observadas começaram nas duas primeiras horas depois do fecho. Estes sinais apontam para desencontro entre horários e necessidades. A sonda geométrica tem condições iniciais e as séries não identificam o motivo de cada recusa. [Diagnóstico de oportunidade](consolidation-opportunities.md)

## 6. Fome e consumo

No piloto emparelhado de 100 habitantes, a fome ≥90 observada por hora passou de 4,53% para 4,28%. O consumo canónico passou de 515 para 530 unidades. Nas janelas das 21h às 7h passou de 134 para 148 unidades. O teste de refeição iniciada antes do fecho confirma que a conclusão ainda depende de uma porção real e válida. A fome extrema do mês será aferida pelo resultado de 3.000 habitantes. [Fome por hora](pilot/hourly-hunger.csv) · [Comparação](pilot/hunger.json) · [Origem de refeições](pilot/household-food.json)

A intervenção no checkpoint do dia 1 confirmou que, nas 48 horas seguintes, o limite de quantidade sob cotação elevada baixou a fome ≥90 de **14,88% para 8,51%** das observações horárias. O controlo histórico da Fase 10 registou 8,51% nessas mesmas horas. Às 7h do dia 3, foram **595** residentes em fome crítica com a correção, **1.058** na versão anterior e **595** na Fase 10. No dia 2, os mercados conservaram 2.184 pães com a correção. A versão anterior já tinha esgotado os cinco. A correção manteve a produção do dia 2, 3.796 unidades, e baixou as viagens acumuladas até ao dia 3 de 22.950 para 20.843. A Fase 10 registou 21.272. O estado inicial da intervenção foi verificado byte a byte e a sua repetição respeitou conservação e integridade. [Medições de 48 horas](price-guard-comparison.json) · [Observações e hash](price-guard-intervention.json)

A trajetória corrigida, iniciada do dia zero, reproduziu os hashes completos do dia 1 e do dia 3 da intervenção independente. [Verificação de equivalência](guarded-intervention-equivalence.json)

## 7. Economia e recuperação

A engine conserva dinheiro e recursos. O desperdício consta do balanço de bens e tem valor contabilístico, sem pagamento. Diferenças em produção, preços, necessidades, comércio e estratégias emergem das regras existentes e dos comportamentos novos. O ARP continua a atuar após falhas dos níveis 4 e 5. Uma compra de recuperação mantém a verificação física no balcão e o dinheiro disponível depois dos compromissos. [Séries económicas dos pilotos](pilot/economy.json) · [Teste de recuperação](../../../tests/phase11-integration.test.ts)

## 8. Desempenho e persistência

O relatório mede CPU dos avanços, RSS, heap, tempos de operações, estado do scheduler e save portátil. Os microtempos dos planeadores e da validade representam parede síncrona. O percurso de 1.000 habitantes chamou 1.164 vezes cada planeador no balcão, com 22,54 ms de parede em orçamento, 11,15 ms na seleção de estratégia e 4,17 ms nas 120 avaliações de paragem. Os tempos pertencem a uma execução de três dias. Os testes verificaram migração, identidade de alimentos, save/load e equivalência de hash após continuar uma viagem e comprar. [Medições](pilot/performance.json) · [Tempos próprios](pilot/planner-timings.json) · [Memória](pilot/memory.json) · [Checkpoints](pilot/persistence.json)

## 9. Defeitos e limites

Os primeiros pilotos revelaram uma duplicação de observação de partida no mesmo minuto em que a notificação incluía vários atores. A contagem canónica permanecia correta. A instrumentação posterior verifica a sequência da perna uma vez por ator. A recolha de resultados distingue as duas observações. O saldo doméstico persistido é o do último cálculo, pelo que o seu instante e a idade dos registos estão no relatório. A avaliação de estratégia fora do ponto de venda usa os dados conhecidos do PNS. [Defeitos e correções](bugs-fixed.md) · [Limites](bugs-open.md)

## 10. Recomendações para a Fase 12

Ligar as prioridades a resultados observados em fome, orçamento, desperdício e deslocações. [Recomendações](recommendations-phase12.md)
