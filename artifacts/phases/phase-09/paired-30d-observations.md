# Alimentação nas duas trajetórias de 30 dias

**A Fase 09 apresentou mais fome crítica em 570 das 720 horas comparáveis.** A proporção de observações de residentes com fome armazenada ≥90 passou de 6,94% no prefixo da Fase 08 para 13,78% na Fase 09. Às 07h do dia 30, passou de 530/3.000 (17,67%) para 2.041/2.999 (68,06%), uma subida de 50,39 pontos percentuais. A diferença persistiu durante várias semanas.

| Intervalo | Observações com fome ≥90 na Fase 08 | Observações com fome ≥90 na Fase 09 | Horas em que a proporção da Fase 09 foi maior |
| --- | ---: | ---: | ---: |
| Dias 1–10 | 10,93% | 14,80% | 121/240 |
| Dias 11–20 | 3,81% | 14,66% | 228/240 |
| Dias 21–30 | 6,08% | 11,87% | 221/240 |

Cada residente presente contribui com uma observação em cada hora amostrada. As percentagens dividem a soma dos residentes no limiar pela soma dos residentes presentes nas mesmas horas. Os 30 checkpoints das 07h têm um perfil distinto. A percentagem de residentes com fome ≥90 foi maior na Fase 09 em 21 manhãs, menor em seis e igual em três. Os dias 12 a 23 e 25 a 30 tiveram percentagens superiores em todas as manhãs.

| Indicador no dia 30 às 07h | Fase 08 | Fase 09 |
| --- | ---: | ---: |
| Fome média, escala 0–100 | 76,63 | 89,79 |
| Alimento produzido, unidades acumuladas | 174.552 | 164.622 |
| Alimento consumido, unidades acumuladas | 175.588 | 162.723 |
| Pão disponível no retalho, unidades nesse instante | 8.684 | 11.520 |
| Residentes empregados | 1.820 | 1.814 |
| Caixa mediana dos residentes, cêntimos | 329.421 | 330.340 |
| Partidas de emigrantes / regressos, acumulados | 32 / 32 | 128 / 127 |
| Viagens de migração concluídas, acumuladas | 42 | 208 |
| Encomendas de frete entregues, acumuladas | 103 | 89 |

O stock final de pão é superior na trajetória com menor consumo acumulado. O total urbano deixa por explicar quem conseguia chegar à loja, pagar e consumir em cada instante. O próximo diagnóstico deve partir de cidadãos expostos às mesmas oportunidades locais e observar o que muda em cada passo da sequência. No ensaio controlado de um dia sobre o mesmo checkpoint histórico da Fase 08, os dois cidadãos focais passaram individualmente de 47 tentativas falhadas de refeição para uma com o ARP ativo. Ambos chegaram ao fim com caixa zero e fome 100. Esse ensaio mede o efeito da recuperação nos dois casos. A causa da diferença urbana ao longo de 30 dias continua em aberto.

## Condições da comparação

Foi usada uma trajetória por revisão. As duas começaram com 3.000 habitantes às 07h (minuto 420), seed `phase06-endurance-v1`, turnos de 60 minutos e checkpoints de 1.440 minutos. Conferimos a igualdade dos totais económicos iniciais e de todo o resumo socioeconómico do primeiro checkpoint. O percurso histórico usa o workload `phase06`, a fonte operacional `999fc2f` e o observador da Fase 08. O novo percurso usa o workload urbano `phase09` com recuperação explícita na fonte `49f494c`. Os saves iniciais têm hashes diferentes. A comparação abrange os primeiros 30 dias dos 60 históricos e os 30 dias completos da trajetória nova.

As 720 observações vão do minuto 480 ao 43.620. O instante inicial fica fora do denominador. As séries usam o mesmo código do observador de necessidades, a mesma escala e o mesmo relógio. As amostras individuais detalhadas tinham 40 e 20 cidadãos, respetivamente. O percurso histórico correu a 5 de novembro e o novo a 13 e 16 de novembro de 2026, com diferentes retomas e instrumentação. Esta comparação sustenta uma conclusão sobre comportamento nas duas trajetórias. Uma estimativa do custo incremental de CPU exige medições emparelhadas na mesma configuração.

Os dados estruturados incluem cada fronteira, o hash portátil, as referências aos blocos originais, a configuração e os hashes das fontes. [31 pares de checkpoints e resumo das 720 horas](paired-30d-observations.json)
