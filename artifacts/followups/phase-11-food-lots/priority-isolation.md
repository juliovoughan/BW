# Separação do efeito da prioridade da refeição

Três replays de 3.000 habitantes partiram do mesmo checkpoint anterior às 07h do dia 2. A origem portátil tem hash `3b715c508d34d9b05099f261d7526a7f093f1403c57640b267d74a12eb4d7881`. Cada replay avançou 30 horas, até às 13h do dia 3, e passou as verificações de conservação e integridade. A variante isolada contém a guarda de refeição e a verificação de validade até à conclusão. Utiliza a previsão, política de compra e cotações de frete anteriores. [Patch isolado](meal-priority-isolation.patch)

| Medida na mesma janela | Fase 11 anterior | Prioridade isolada | Complemento integrado |
| --- | ---: | ---: | ---: |
| Pernas aceites | 13.071 | 11.967 | 12.451 |
| Falhas registadas pelo ARP | 1.628 | 1.514 | 2.420 |
| Residentes com fome ≥90 às 13h | 601 | 603 | 681 |
| Fome média às 13h | 66,19 | 66,19 | 67,60 |
| Residentes com fome ≥90 em Wetland às 13h | 595 | 595 | 595 |
| Residentes com fome ≥90 em Forest às 13h | 0 | 0 | 82 |

A prioridade isolada reproduziu a redução de pernas com pequeno efeito sobre a fome crítica ao fim desta janela. Na revisão integrada, a fome crítica adicional apareceu sobretudo em Forest, e as falhas de abastecimento subiram. A diferença entre as duas últimas colunas inclui o planeamento por lotes e as cotações válidas de frete. O ensaio separa o efeito da prioridade do restante conjunto, sem atribuir toda a diferença a uma única regra do planeador. Os perfis deste replay isolado decorrem em concorrência com o ensaio prolongado e servem apenas como evidência comportamental. [Baseline e final](benchmark-summary.md) · [Replay isolado](priority-only-3000.json)
