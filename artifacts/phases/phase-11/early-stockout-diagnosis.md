# Diagnóstico do stock alimentar nos primeiros três dias

O primeiro ensaio da Fase 11 com 3.000 residentes esgotou o pão dos cinco mercados no dia 2. O controlo da Fase 10 terminou o mesmo dia com 2.743 pães no retalho. Nos dois percursos, os mercados começaram com 720 pães, a produção acumulada foi de 3.796 unidades e ainda não havia perdas por expiração. A diferença explica-se pela saída de pão para os residentes. [Estado inicial comparável](matched-initial-state.json)

| No checkpoint do dia 2, às 7h | Fase 10 | Primeira Fase 11 |
| --- | ---: | ---: |
| Pão vendido desde o início | 1.750 | 4.494 |
| Pão entregue como benefício a trabalhadores | 23 | 22 |
| Pão no retalho | 2.743 | 0 |
| Consumo acumulado | 10.034 | 9.651 |
| Unidades guardadas em despensa | 739 | 3.862 |
| Unidades transportadas por residentes | 0 | 3 |
| Residentes com despensa abastecida | 739 | 1.530 |

A diferença de 3.126 unidades retidas pelos residentes resulta de 2.744 unidades adicionais vendidas, 383 unidades a menos consumidas e uma unidade a menos entregue a trabalhadores. Em ambos os percursos, o balanço doméstico parte de 9.000 unidades. A Fase 11 vendeu mais unidades a menos compradores neste intervalo crítico, sem que aumentasse a produção.

## Preço e quantidade nas transações

Entre os minutos lógicos 1860 e 3300, as compras de pão nos cinco mercados tiveram o preço unitário de **371 cêntimos** em ambos os percursos. A Fase 10 teve 1.750 compras de uma unidade. A Fase 11 teve 1.516 compras, das quais três de uma unidade, 75 de duas e 1.438 de três, para um total de 4.467 unidades. Os outros 27 pães acumulados na Fase 11 foram vendidos no primeiro dia. No checkpoint do dia 2, os 1.516 moradores com estratégia registada usavam `DAILY`.

| Região | Pães comprados no dia 2, Fase 10 | Pães comprados no dia 2, primeira Fase 11 |
| --- | ---: | ---: |
| Costa | 346 | 881 |
| Floresta | 327 | 895 |
| Ilha | 355 | 898 |
| Cidade | 358 | 897 |
| Zona húmida | 364 | 896 |

A primeira Fase 11 registou 1.823 unidades vendidas entre as 9h e as 12h e 2.538 antes das 16h. Na Fase 10, as compras deste dia concentraram-se entre as 17h e as 20h. A estratégia `DAILY` calculava a quantidade para um dia inteiro mesmo quando a previsão apontava para uma porção. A estimativa de 82,95 de nutrição por dia arredonda para três pães de 40 pontos por unidade. A concentração resultou em grande parte de compras diárias. Até ao dia 3, as métricas contaram 2.496 compras `DAILY` e duas `SHORT`.

## Efeito observado na fome

Os primeiros dois dias registaram zero observações de fome ≥90 em ambos os percursos. A diferença aparece no terceiro dia, com prevalência acumulada nas primeiras 72 horas de 5,68% na Fase 10 e 9,92% na primeira Fase 11. No checkpoint do dia 3, ambos tinham 595 residentes com fome ≥90 a abrigar-se. A Fase 11 tinha 1.058 residentes com fome ≥90 no total, todos em regiões sem alimento no retalho segundo o observador. No mesmo instante, havia 1.806 unidades nas despensas, contra 727 no controlo. Até esse checkpoint, 735 unidades já tinham expirado na Fase 11. A expiração pode contribuir para a evolução do terceiro dia. As contas do dia 2 mostram que a primeira falta de stock ocorreu antes dessas perdas.

## Intervenção em avaliação

Quando o preço observado no balcão sinaliza escassez, limitar a compra à previsão de necessidade até à próxima oportunidade, com pelo menos uma porção para uma necessidade imediata. A hipótese inicial usa uma cotação de pelo menos 125% do preço base do produto. Para pão, o limiar é de 250 cêntimos e teria incidido sobre todas as compras observadas no segundo dia. A proposta limita também o volume disponível aos candidatos multi-dia durante a cotação alta. Compras maiores continuam elegíveis a preços menos pressionados, sujeitas ao orçamento, validade, stock e capacidade. O preço serve de sinal de decisão para o NPC. Preço alto e escassez física podem divergir. É preciso repetir o cenário com a mesma seed para testar o efeito sobre stock, fome, viagens, consumo, desperdício e recuperação.

### Proveniência

O controlo é o ensaio `9d058176-b48c-4b8a-a6c3-74007e00598d` da Fase 10. A Fase 11 inicial é `155d1ff6-f490-43d1-8564-7548af574714`, revisão `eec53f2`. Os checkpoints do dia 2 têm hashes portáteis `d0a4350c5ececc392a544b3aaf68b048dd06e7cdab71eccd4f96bc3f47b10c45` e `7eff7a7a7c1f7f50b62aa6e7f54bfed21cce4c72062ad233b0273053314a3394`. Agregaram-se `life`, `economy` e a reserva do observador nos limites confirmados. As quantidades, os horários e os preços do dia 2 vêm das transações aceites lidas em `world.transactions` via `CheckpointStore.readPath`, selecionando `Purchase: bread ×N from work-<região>-0001` no intervalo indicado e dividindo o total pago por `N`.
