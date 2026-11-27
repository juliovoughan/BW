# Fome nos dias 3 e 4 do ensaio de 3.000 residentes

A Fase 12 teve **10.025 observações críticas adicionais no dia 4** perante a Fase 11 com lotes, das quais **9.791 fora de Wetland**. Os quatro percursos tinham a mesma trajetória horária de inundação em Wetland. O aumento fora da região e a prateleira vazia em mais observações sugerem examinar como o alimento disponível chegou aos residentes e em que quantidades. [Série confirmada Fase 12](endurance-daily-observations.csv) · [Série histórica Fase 11](../../followups/phase-11-food-lots/monthly/daily-comparison.csv)

| Execução | Dia 3 · fome ≥90 na cidade | Dia 3 · Wetland | Dia 4 · fome ≥90 na cidade | Dia 4 · Wetland |
| --- | ---: | ---: | ---: | ---: |
| Fase 12, runtime `f0c90bfd…` | 13.317 · 18,50% | 9.829 | 29.096 · 40,41% | 13.518 |
| Fase 11 com lotes `5c2f1ac` | 13.351 · 18,54% | 12.257 | 19.071 · 26,49% | 13.284 |
| Fase 11 anterior aos lotes `9b1f3f4` | 12.256 · 17,02% | 12.256 | 18.473 · 25,66% | 14.280 |
| Fase 09 corrigida, execução histórica `278bb66` | 12.233 · 16,99% | 12.233 | 15.177 · 21,08% | 14.280 |

Foram incluídas 24 leituras por dia em cada execução, com 72.000 observações de residentes por linha e dia. Os dias 3 e 4 terminam nos minutos lógicos 4.740 e 6.180, ambos às 07h. Foram admitidas as amostras até à fronteira da cadeia confirmada pelo manifesto. A sequência parte da seed `phase06-endurance-v1`. As referências são execuções históricas de regras diferentes e comparam trajetórias completas desde o início. [Agregação confirmada](../../../tools/report/phase12.py) · [Report da Fase 09 corrigida](../../followups/food09/corrected-comparison.md) · [Configuração histórica comparada](../../followups/phase-11-food-lots/initial-controls.json)

| Indicador do dia 4, cidade | Fase 11 com lotes | Fase 12 |
| --- | ---: | ---: |
| Unidades produzidas | 3.018 | 3.024 |
| Unidades compradas | 3.002 | 3.013 |
| Recibos de compra alimentar | 2.867 | 1.080 |
| Unidades por recibo | 1,05 | 2,79 |
| Unidades consumidas | 3.390 | 3.225 |
| Unidades na despensa às 07h | 145 | 1.116 |
| Observações críticas sem alimento no retalho regional | 4.629 | 26.726 |
| Observações críticas com alimento no inventário pessoal | 297 | 4 |
| Falhas do ARP registadas no dia | 5.566 | 9.875 |

- A inundação de Wetland foi ≥0,6 em todas as 24 leituras do dia 3 e nas primeiras 18 do dia 4. Já havia fome em abrigo nas referências, e a Fase 12 registou menos observações críticas em Wetland no dia 3. O pico extra no dia 4 concentrou-se sobretudo na costa, na cidade e na ilha. A inundação é um fator observado, com impacto independente por medir.
- No dia 3 a Fase 12 comprou 3.082 unidades com 1.138 recibos, contra 3.981 unidades com 3.844 recibos no histórico com lotes. No dia 4 o volume agregado converge, as compras continuam maiores e as despensas retêm mais alimento. O padrão é compatível com um abastecimento concentrado e menos acesso em certos horários. Os recibos ainda precisam de ser agrupados por residência e estabelecimento para medir essa distribuição.
- O observador classifica a existência de inventário de retalho na região e a capacidade de pagar pelo preço mínimo com o saldo disponível. A métrica de retalho omite distância, validade futura, acesso durante inundações e dinheiro já comprometido. O indicador de alimento próprio conta inventário pessoal bruto, com as despensas medidas apenas no agregado. As recusas registadas por validade ou orçamento no balcão foram zero no dia 4 nas duas versões. Tentativas contadas por falta de stock foram 16.597 na Fase 12 e 13.692 no histórico de lotes. Os dois percursos registam as recusas em estágios próprios e os números podem incluir várias tentativas do mesmo residente. [Instrumento de retalho](../../../tools/audit/phase08-observer.ts)
- Há uma diferença de código testável. A Fase 11 passava `forecast.uncoveredNutrition` e o instante estimado da refeição ao planeador no balcão. A Fase 12 transporta a intenção e reavalia a compra, usando por omissão um dia de necessidade nutricional quando o pedido vem do PNS. Essa alteração pode contribuir para o maior número de unidades por recibo. Falta um replay de intervenção que mantenha a mesma fila e varie apenas a janela nutricional do checkout. [Previsão de abastecimento](../../../packages/simulation/src/food/provisioning.ts) · [Criação dos pedidos](../../../packages/simulation/src/population/engine.ts) · [Compra no balcão](../../../packages/simulation/src/actions/buy-food.ts)

O teste de intervenção no balcão manteve o dinheiro, stock, validade, preço de escassez e urgência fixos. Alterou só o défice nutricional passado ao contrato. O cálculo diário por omissão cotou três pães por 900 cents. Com o défice preditivo de 9,4 para a próxima oportunidade, cotou um pão por 300 cents e o resolvedor fez o débito e a transferência uma vez. Isto demonstra o mecanismo num cenário controlado. A fração do pico populacional atribuível ao mecanismo carece de uma intervenção longa. [Teste controlado](../../../tests/action12-trade.test.ts)

## Novo controlo de quatro dias

O mesmo runtime foi iniciado no modo `phase11`, com a mesma seed, população e estado inicial partilhado. No dia 3 houve 13.344 observações críticas no controlo e 13.317 na Fase 12. No quarto dia houve 18.862 no controlo e 29.096 na Fase 12, sempre em 72.000 observações. Às 07h do quarto dia concluído, 1.059 residentes estavam em fome crítica no controlo e 1.452 na Fase 12. Nos quatro dias, as refeições contadas ficaram próximas, 18.251 e 18.200, e as falhas registadas pelo ARP passaram de 6.656 para 20.554. O padrão confirma o pico com a revisão atual da Fase 11. O conjunto da nova fila, retomas e dimensionamento de compra continua a variar entre os dois percursos. [Evidência do controlo](control-phase11-3000-4d.json) · [Série comparável](matched-first-four-days.csv)

O replay pareado de Wetland dos dias 7–8 parte de um checkpoint comum e descreve outra janela. Nesse caso houve alívio inicial mais rápido e nova escassez no fim da Fase 12. As duas investigações são complementares para distinguir insuficiência de produção, distribuição ao longo do dia e reacções da fila. [Replay pareado](replays.md)
