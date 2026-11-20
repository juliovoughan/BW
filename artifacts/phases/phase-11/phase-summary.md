# Fase 11 — economia alimentar doméstica

## 1. Resumo executivo

Com 3.000 habitantes ao longo de 30 dias, o novo planeamento reduziu as pernas pessoais aceites de **308.729 para 279.598 (−9,4%)**. A fome crítica medida por hora passou de **4,60% para 5,35% (+0,75 pontos percentuais)**. A Fase 11 preservou o consumo após o fecho e encerrou com reservas maiores. A combinação de menos viagens e fome igual ou inferior à Fase 10 ainda não foi atingida. O workload `phase11` continua opt-in. [Gráfico da comparação](measurements/trajectory.svg) · [Série horária](measurements/hourly-hunger.csv)

| Ensaio final | Resultado | Checkpoint |
| --- | --- | --- |
| 10, 100, 300 e 1.000 habitantes × 3 dias | `PASSED` | 3 dias em cada cenário |
| 3.000 habitantes × 30 dias | `PASSED` | 30 dias, restaurado e verificado |
| 3.000 habitantes × 60 dias | `PASSED` | 60 dias, restaurado e verificado |
| 10.000 habitantes × 1 dia | `PASSED` | 1 dia, restaurado e verificado |

A fonte operacional é `9b1f3f4`. A Fase 10 corrigida passou 638 testes em 95 ficheiros. A revisão operacional passou **664 em 100 ficheiros**. Após acrescentar dez casos de auditoria, a suíte passou **674 em 102 ficheiros**, com TypeScript, catálogos e build aprovados. O par de 30 dias usa a seed `phase06-endurance-v1`, necessidades e nutrição iguais, comércio 07h–21h, ARP ligado e CTS desligado. O ensaio de 60 dias estende o de 30 e tem os mesmos 31 hashes até ao dia 30, incluindo a fronteira inicial. A passagem certifica execução e integridade. A fome e as viagens são avaliadas separadamente. [Baseline](baseline.json) · [Suíte final](checks.log) · [Prova do estado inicial](matched-initial-state.json) · [Execuções](measurements/endurance.json) · [Pilotos finais](guarded-pilots/endurance.json)

## 2. Orçamento doméstico

O plano reserva renda, atrasados, despesas recorrentes e uma tarifa essencial quando cotada. Prevê rendimentos com base no contrato e no trabalho registado. As compras usam saldo disponível hoje. Um teste conservou 900 cêntimos para duas obrigações após pagar 200 por pão. Com todo o saldo comprometido, o cidadão conservou o dinheiro e registou uma falha vital de abastecimento. [Testes de orçamento](../../../tests/phase11-budget.test.ts) · [Interação no runtime](../../../tests/phase11-integration.test.ts)

No dia 30, o último registo dos 3.000 cidadãos dava um orçamento alimentar mediano de 1.740 cêntimos, com p10 de 1.624 e p90 de 2.970. A reserva essencial mediana era de 250 cêntimos e 46 registos indicavam défice previsto. Foram detetadas 283 avaliações com défice durante o ensaio, com repetição possível do mesmo cidadão. Dos registos finais, 484 tinham mais de um dia e 339 indicavam salário futuro, todos a 120 minutos. São avaliações no instante de compra ou tentativa, com a sua própria idade. Uma mudança de caixa ou carreira altera a próxima avaliação. [Orçamentos](measurements/budgets.json) · [Contadores](measurements/planner-timings.json)

## 3. Estratégias alimentares

As compras com estratégia registada foram **86.501 `DAILY` e 1.228 `SHORT`**. No dia 30, 2.969 moradores tinham `DAILY` como último registo e 31 tinham `SHORT`. Os 31 estavam empregados e tinham saldo de pelo menos 10.000 cêntimos. Os 105 moradores abaixo desse saldo tinham `DAILY`. Esta distribuição mostra associação com o saldo e o emprego. O teste isolado mostra que menor capital ou uma visita rápida favorece `DAILY` e uma deslocação cara pode favorecer `SHORT`. O ensaio mensal não isola o efeito de cada obrigação ou preferência. [Estratégias](measurements/strategies.json) · [Teste controlado](../../../tests/phase11-strategy.test.ts)

A despensa manteve quatro porções. `WEEKLY` e `EXTENDED` funcionaram em testes com prazo e espaço suficientes e não surgiram nas compras do cenário. `PREPARED_MEALS` e `HYBRID` ficaram pendentes de um comércio real de refeições prontas. Ainda na primeira tentativa mensal, a estratégia `DAILY` comprava frequentemente três porções. As compras em simultâneo esgotaram o pão do retalho antes da primeira expiração. A revisão limita a quantidade ao défice próximo quando o produto no balcão custa pelo menos 25% acima da sua referência. [Diagnóstico e balanço](early-stockout-diagnosis.md) · [Teste corrigido](stock-guard-verified.stdout.log)

## 4. Validade e desperdício

A engine consumiu por ordem de validade e preservou o prazo em compras, despensa, frete e reserva durante uso de objetos. Uma porção expirada no minuto de conclusão já não entrega nutrição. Os testes cobrem transporte restaurado, migração determinística e rollback de lotes e quantidade. [Testes de transações](../../../tests/phase11-expiry.test.ts)

Aos 30 dias, expiraram **11.495 unidades de pão**, com valor contabilístico de **1.967.046 cêntimos** e 1.933 atores no contador de perdas. Os lotes marcados eram 9.456 unidades `DAILY` e 1.708 `SHORT`; 331 estavam sem estratégia. Wetland registou a maior perda regional, 3.179 pães. A idade média das porções consumidas era 25h38. Foram guardados 4.033 pães ou outras porções na despensa no dia 30. A capacidade limitou a acumulação individual, mas o volume expirado e a concentração inicial comprovam risco de sobrecompra. O valor perdido inclui stocks da cadeia e transferências, com valor de livro e sem reembolso. Aos 60 dias a perda acumulada atingiu 31.105 unidades e 4.378.794 cêntimos. [Validade, perdas por estratégia, região e ator](measurements/perishability.json)

## 5. Consolidação de viagens

Nos 30 dias, houve **98.346 partidas exclusivas de abastecimento**, 198 primeiras pernas consolidadas e 96 outras partidas para lojas ou sem classificação precisa. Em 196 paragens houve compra e continuação aceite ou já no destino previsto; duas foram abandonadas. No total, o plano de paragens acrescentava cerca de 15 km e 455 minutos. As pernas que chegaram percorreram 85.612 km em 1.201.786 minutos no relógio do mundo. O observador reconciliou todas as pernas aceites, chegadas e cancelamentos com o ledger. A contagem aumenta na entrada em trânsito, antes do primeiro movimento. Os 12 cancelamentos na Fase 11 ocorreram no mesmo minuto de aceitação. A série histórica mensal permite comparar as pernas totais e os seus estados terminais. [Auditoria de mobilidade](travel-counter-audit.md) O teste de 100 habitantes sob a mesma instrumentação conteve 155→153 partidas exclusivas, 484→486 pernas totais, sem consolidação aceite. Com 198 paragens no mês, o consolidator por si só não explica a redução de 29.131 pernas. [Viagens](measurements/travel-consolidation.json) · [Pilotos finais](guarded-pilots/travel-consolidation.json)

O teste integrado confirmou ida ao mercado, compra e continuação física para o trabalho, inclusive após restauro. Valida abertura, tarifa, distância, desvio e horário. Fome crítica pode justificar uma viagem imediata. Na sonda do cenário inicial, 1.325 de 1.835 idas ao trabalho tinham uma alternativa cotável quando avaliada à hora do turno. No ensaio anterior à correção, cerca de 77,7% das viagens de regresso a casa saíram nas duas primeiras horas depois do fecho. A sonda identifica uma oportunidade de horário sob condições conhecidas, com cobertura insuficiente para atribuir cada recusa real. [Diagnóstico de oportunidade](consolidation-opportunities.md) · [Testes de percurso](../../../tests/phase11-trips.test.ts)

## 6. Fome e refeições

| Indicador | Fase 10 | Fase 11 |
| --- | ---: | ---: |
| Fome ≥90 por residente observado a cada hora | 4,60% | 5,35% |
| Fome média ponderada pelas 720 horas | 58,30 | 58,50 |
| Fome ≥90 entre as 21h e as 7h | 4,73% | 5,49% |
| Fome ≥90 às 7h do dia 30 | 25 / 3.000 | 37 / 3.000 |
| P95 de fome às 7h do dia 30 | 70,64 | 70,50 |
| Refeições de comida própria | 177.155 | 176.242 |
| Do inventário pessoal | 130.383 | 98.975 |
| Da despensa | 46.772 | 77.267 |
| Refeições das 21h às 7h | 45.507 | 49.652 |

A Fase 11 concentrou a regressão no início. Os primeiros oito dias registaram 12,94% de fome crítica, contra 10,66%. Do dia 9 ao 30, os valores foram 2,57% e 2,37%, respetivamente. Wetland representou 12.198 das 13.123 observações críticas adicionais entre os dias 4 e 8. A perda de uma porção inicial coincidiu com a subida na fome de 370 cidadãos emparelhados no dia 4. Houve casos de falha real de estoque ao abrir, depois reposição durante a manhã e nova tentativa só no dia seguinte. Estes registos identificam dois mecanismos locais que podem coexistir. Aos 60 dias, a Fase 11 acumulou 4,20% de fome crítica e fechou com 142 dos 3.000 residentes com fome ≥90 às 7h. Nos dias 31–60, a incidência foi de 3,06%, num trecho sem controlo comparável da Fase 10. [Série horária](measurements/hunger.json) · [Origem das refeições](measurements/household-food.json) · [Auditoria inicial de Wetland](guarded-early-hunger.md)

No primeiro ensaio, as compras extra esgotaram todo o pão dos mercados no segundo dia, antes de expirar qualquer lote. Partindo do mesmo checkpoint do primeiro dia, limitar a compra sob preço elevado conservou 2.184 pães no retalho no dia 2 e reduziu a fome crítica das 48 horas seguintes de 14,88% para 8,51%. Às 7h do dia 3 houve 595 residentes em fome crítica, face a 1.058 antes da correção. O controlo da Fase 10 também teve 595. A trajetória iniciada do zero reproduziu ambos os hashes da intervenção. [Comparação causal controlada](price-guard-comparison.json) · [Equivalência](guarded-intervention-equivalence.json)

## 7. Economia e ARP

A produção alimentar passou de 173.634 para 187.644 unidades. As vendas de retalho passaram de 160.979 para 88.996 operações e de 168.085 para 182.351 unidades. O gasto subiu de 35.315.513 para 41.566.190 cêntimos. As duas janelas horárias de maior volume, com término às 8h ou às 19h, passaram de 59,2% para 34,3% das unidades compradas. A procura ficou mais distribuída por hora do dia neste ensaio, apesar da pressão local no início. Os cinco mercados mantiveram-se abertos e as importações confirmadas subiram de 26.017 para 32.859 unidades de bens. Entre os dias 30 e 60, os registos com défice passaram de 46 para 150 e o saldo mediano dos residentes subiu de 339.992 para 357.951 cêntimos. O défice previsto mede a situação de cada morador na última avaliação, com idades diferentes. [Economia](measurements/economy.json) · [Volume horário](measurements/hourly-hunger.csv)

O ARP continua restrito a falhas de níveis 4 e 5, depois da tentativa real, com dinheiro e stock revalidados. As falhas totais passaram de **32.774 para 35.700 (+8,9%)**, as de abastecimento de **28.214 para 31.264**, e as de produto indisponível de 26.476 para 29.649 no canal de abastecimento. Nos 30 dias seguintes a Fase 11 registou 3.093 novas falhas de fundos e 70 de loja fechada nesse canal. Os checkpoints da trajetória verificam conservação, com as perdas irreversíveis registadas na perecibilidade. [ARP e ramos de falha](measurements/household-food.json) · [Economia e recuperação diária](measurements/economy.json)

## 8. Desempenho e persistência

| Medida mensal no par de 3.000 | Fase 10 | Fase 11 |
| --- | ---: | ---: |
| CPU dos avanços | 75,07 min | 73,41 min |
| CPU dos processos completos | 96,04 min | 93,18 min |
| Parede dos processos completos | 90,87 min | 87,93 min |
| Parede por avanço, mediana / p95 | 3,34 / 20,30 s | 3,64 / 19,07 s |
| Pico RSS do processo | 3,55 GiB | 3,36 GiB |
| Pico heap usado amostrado | 2,00 GiB | 1,95 GiB |
| Save portátil | 259.751.547 B | 252.487.080 B |
| Checkpoint final, só escrita | 42,13 s | 44,23 s |

Os 88.043 cálculos de orçamento e estratégia somaram 922 e 795 ms de parede, respetivamente. Foram 281 ms em 16.529 avaliações de paragem e 135 ms em 170 tarefas de validade. Os tempos síncronos podem sobrepor-se a tempos dos subsistemas. O avanço da população continua a representar trabalho muito maior. Na cauda de latência, o p99 por avanço subiu de 26,36 para 27,23 s. Os valores de CPU e RSS são de uma trajetória por revisão, em períodos diferentes da mesma classe de ambiente. O piloto de 100 habitantes subiu de 6,13 a 6,56 s de CPU de avanço. O save mensal menor é um resultado da trajetória com históricos diferentes. Os últimos registos domésticos ocupavam 794.833 B de valores em JSON e o estado de perecibilidade 283.170 B, incluindo os lotes. Estas medidas de conteúdo serializado não estimam RAM. [Tempos dos planeadores](measurements/planner-timings.json) · [Perfis](measurements/performance.json) · [Memória](measurements/memory.json) · [Persistência](measurements/persistence.json)

O dia 60 chegou a **385.917.942 B**, **5,05 GiB de RSS** e 74,39 s de escrita do checkpoint final. O stress chegou a **87.404.433 B** e **1,61 GiB de RSS** em 10,54 min de parede do processo. Os restauros isolados levaram 16,47 s (30 dias), 34,28 s (60 dias) e 4,63 s (stress) só para carregar o checkpoint. A validação reproduziu exatamente o hash portátil e os bytes, incluindo RNG e scheduler. A continuação com avanço após restauro também passou em cenário menor. [Restauro 30 dias](guarded-main-readback.json) · [Restauro 60 dias](guarded-60-readback.json) · [Restauro 10.000](guarded-stress-readback.json) · [Extensão em par controlado](fork-validation.json)

## 9. Defeitos e limites

Corrigimos a reserva comercial excessiva durante escassez a preço elevado, a contagem duplicada do observador e a classificação prematura de uma extensão retomável. A tentativa anterior à correção terminou por sinal explícito aos seis dias confirmados. A interrupção do piloto de 1.000 ficou incompleta sem causa comprovada até a sua retoma passar. Continuam abertos a fome nos primeiros dias, as falhas por caixa insuficiente observadas na extensão e a baixa utilização de paragens com a agenda atual. A Fase 11 foi testada em modo headless. A auditoria encontrou 52 pernas reais entre casa e loja de um único cidadão, porque a provisão preventiva substituía a refeição disponível em casa e a validade impedia compras no balcão. A frequência no ensaio de 3.000 habitantes continua por medir. A UI, a economia de restaurantes e a consolidação de várias paragens ficaram fora da implementação. [Rastreio do ciclo](travel-loop-00087.md) [Corrigidos](bugs-fixed.md) · [Abertos](bugs-open.md) · [Comandos e retomada](continuation.md)

Uma primeira recolha do relatório de casos individuais, durante outras medições, terminou com um timeout num caso de carreira e um timeout de atualização do runner. Os dois registos ficaram em arquivo. A repetição sem o ensaio longo em paralelo passou os 674 casos, preservando os limites e o runtime. O build também passou com avisos existentes de empacotamento. [Tentativa com timeout](final-cases.stderr.log) · [Comando final](audit-final-check.command.json) · [Casos individuais](vitest.json)

## 10. Recomendações para a Fase 12

Priorizar o acesso durante a janela útil de mercado, a conservação da validade para o consumo seguinte e a escolha física de paragens em momentos já previstos na rotina. Os critérios de avaliação incluem fome, custo para os moradores, viagens e desperdício, com mais seeds. [Recomendações com evidências](recommendations-phase12.md)
