# Fome após a limitação das compras com prémio

A comparação entre a Fase 10 e a Fase 11 com a limitação de quantidade pelo preço cobre as **192 horas confirmadas** até ao dia 8. As duas séries somam 575.584 observações de residentes, cada uma ponderada pelo número de residentes naquela hora. A fome ≥90 passou de **61.345 (10,66%) para 74.463 (12,94%)**. As populações diárias de ambas as séries coincidem até este limite.

| Dia | Observações de fome ≥90, Fase 10 → 11 | Wetland, Fase 10 → 11 | Novas unidades expiradas na Fase 11 |
| --- | ---: | ---: | ---: |
| 1 | 0 → 0 | 0 → 0 | 0 |
| 2 | 0 → 0 | 0 → 0 | 0 |
| 3 | 12.261 → 12.256 | 12.261 → 12.256 | 308 |
| 4 | 15.722 → 18.473 | 12.060 → 14.280 | 305 |
| 5 | 13.527 → 18.002 | 1.710 → 5.033 | 0 |
| 6 | 10.061 → 12.008 | 3.371 → 5.560 | 0 |
| 7 | 6.926 → 8.874 | 1.403 → 3.792 | 0 |
| 8 | 2.848 → 4.850 | 1.715 → 3.792 | 0 |

Nos dias 4 a 8, Wetland representa 12.198 das 13.123 observações críticas adicionais. As observações de abrigo no dia 3 foram praticamente iguais. No dia 4, 2.697 das 2.751 observações adicionais ocorreram entre as 21h e as 7h. Nos dias 6 a 8, houve 5.897 observações críticas adicionais, embora as observações desse grupo em regiões sem stock de retalho tenham diminuído em 2.300. Nesse mesmo intervalo houve 3.337 observações adicionais com oferta aberta e aparentemente pagável e 4.860 com stock regional atrás de lojas fechadas. A classificação de acesso usa disponibilidade regional. A prova de compra depende do local, hora, ação e orçamento de cada residente.

## Perdas iniciais e o mesmo grupo nos dias seguintes

A Fase 11 registou 613 unidades de pão expiradas pelos dias 3 e 4, das quais 522 em Wetland. As 282 unidades marcadas com `DAILY` faziam parte de lotes comprados com essa estratégia. Em Wetland, às 7h do dia 4, cada um dos 370 residentes emparelhados por identidade que ficou com fome ≥90 após ter <90 no controlo teve exatamente uma unidade própria expirada. Todos os 370 tinham uma última refeição observada mais recente no controlo, com uma diferença média de 56,5 horas. Às 7h do dia 8, havia 129 residentes emparelhados agora em fome crítica e 32 que saíram da faixa crítica em Wetland. Dos 129, 115 tinham perdas alimentares próprias anteriores. Os 129 estavam com uma rotina atualizada, sem pão pessoal ou na residência atual e com uma falha recente de abastecimento classificada como `ITEM_UNAVAILABLE`. A última refeição observada neste grupo foi às 7h23, 23 minutos após o checkpoint do dia 4. A ligação por cidadão associa a perda inicial às refeições adiadas. Um ensaio de intervenção isolado é necessário para atribuir o efeito da perda na trajetória posterior.

## Sequência reproduzida no registo da loja de Wetland

A loja abriu no minuto lógico 10500 com **265 pães** a 475 cêntimos. O lote mais antigo ainda tinha 55 horas de validade. As 265 vendas aceites entre os minutos 10501 e 10528 foram de uma unidade cada e absorveram todo o stock da abertura. A próxima venda aconteceu no minuto 10621. O cidadão `npc-00723` registou falha de compra no minuto 10532. Era a oitava falha consecutiva dessa categoria e o próximo prazo ficou no minuto 11972, 24 horas depois. Às 7h seguintes, minuto 11940, o mesmo mercado tinha **757 pães** a 349 cêntimos com pelo menos 53 horas de validade. O cidadão continuava sem comida, já no minuto da sua próxima decisão normal e a 32 minutos de poder repetir a tentativa. Este caso identifica uma coincidência entre retestar no pico de abertura e adiar a nova tentativa mesmo após chegar oferta. O reteste durante uma janela posterior conhecida deve ser ensaiado separadamente antes de concluir que o resultado se mantém à escala da cidade.

As séries horárias vêm da cadeia admitida pelo coletor `tools/report/phase09.py` para os ensaios `9d058176-b48c-4b8a-a6c3-74007e00598d` e `ecbcb067-9db4-41c5-a008-a0204069491b`. A comparação individual cruzou `world.citizens`, `world.demography.residency`, `world.life.foodShelfLife.wasteByActor` e o estado do observador de cada limite, verificando a referência do hash portátil. A análise de loja leu os lotes, a falha do cidadão e as transações de venda por `CheckpointStore.readPath`, que verifica as páginas. Os hashes portáteis da Fase 11 no dia 7 e no dia 8 foram `e21a3f5aa39cabcca639a36a0e8329665d892b07560221af268dda1e0105822b` e `cf7fa3815e7ab4353e20bc92f7524d6110c596863c7e32e7f2a9027f3ca98200`. A análise usou leituras isoladas dos checkpoints confirmados.
