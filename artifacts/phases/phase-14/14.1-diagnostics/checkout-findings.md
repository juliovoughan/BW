# Fase 14.1 — Resultado da intervenção no checkout

Os dois braços partiram do mesmo checkpoint `phase12` no minuto 3.300. A única alteração na cópia tratada ativou a revalidação da previsão PNS para compras qualitativas. A condição de quantidade explícita, o orçamento, o resolvedor, os preços e as regras de produção permaneceram os do mesmo código. As duas cópias terminaram no minuto 6.180. O controlo reproduziu integralmente o hash oficial e histórico desse ponto. A intervenção valida o efeito condicionado ao estado de origem e à seed do ensaio. [Configuração e alteração isolada](intervention-prepared.json) · [Método](intervention-procedure.md) · [Resultados completos](checkout-intervention.json)

## Primeiro efeito confirmado

No minuto 3.318, o residente `npc-00992` tinha a mesma intenção PNS no mercado de Forest. As duas cópias apresentaram o mesmo digest dos comandos anteriores, a mesma revisão, RNG e scheduler. A cotação habitual usou o défice diário por omissão. A revalidação usou a janela da próxima necessidade e o alimento próprio válido. Cada braço confirmou o efeito pelo resolvedor, com **três pães por 1.470 cents** no controlo e **um pão por 490 cents** no tratamento. O preço unitário foi 490 cents em ambos. [Cotações e débitos](checkout-intervention.json) · [Contrato de compra](../../../../packages/simulation/src/actions/buy-food.ts#L65)

## Efeito medido na cidade

| Indicador do quarto dia | Controlo | Revalidação PNS isolada |
| --- | ---: | ---: |
| Observações de fome ≥90 | 29.096 / 72.000 | 16.297 / 72.000 |
| Fome crítica horária | 40,41% | 22,63% |
| Residentes com fome ≥90 às 07h finais | 1.452 | 841 |
| Produção alimentar medida | 3.024 | 3.054 |
| Compras efetivas | 1.080 | 2.944 |
| Unidades compradas | 3.013 | 3.045 |
| Unidades por compra | 2,79 | 1,03 |
| Unidades consumidas | 3.225 | 3.505 |
| Pernas físicas de compras | 4.327 | 4.798 |
| Falhas ARP totais | 9.875 | 11.262 |
| Falhas ARP repetidas | 7.350 | 6.044 |

O recálculo da quantidade teve um efeito causal de **−12.799 observações críticas** no quarto dia, equivalente a **−17,78 pontos percentuais**. Os residentes compraram praticamente o mesmo volume em mais transações, com mais refeições observadas. A concentração das quantidades por compra foi portanto uma causa importante do pico neste cenário. Esta intervenção não separa os mediadores posteriores, como distribuição regional do stock, acesso temporal e decisões de trabalho. A hipótese de dupla subtração permanece `NOT VERIFIED`; o primeiro caso reproduzível resulta da alteração da janela de previsão. [Séries oficiais](food/food-analysis.md) · [Experiência](checkout-intervention.json)

A regra isolada adicionou 471 pernas de compras e 201 pernas totais no quarto dia. No terceiro dia teve 979 pernas totais a menos. Ao longo dos dois dias da intervenção, as pernas totais caíram 778 e as de compras caíram 24. A regra afeta deslocações e ARP conforme o momento. Estes dados não atribuem a ela o aumento total da Fase 13 nas cinco seeds. [Viagens](travel-analysis.md) · [Séries da intervenção](checkout-intervention.json)
