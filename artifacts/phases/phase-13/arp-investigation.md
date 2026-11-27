# Recuperação adaptativa

Os contadores dos ensaios mensais confirmam que as falhas repetidas explicam o aumento do total de 36.911 para 55.158. As primeiras ocorrências e as não repetidas diminuíram 282. Cada reobservação de falta de stock após a retoma é uma tentativa física contabilizável. O número de repetições por si só não identifica quais poderiam ter sido evitadas. [Dados estruturados](arp-failure-breakdown.json)

| Métrica confirmada | Fase 11 com lotes | Fase 12 |
| --- | ---: | ---: |
| Falhas canónicas | 36.911 | 55.158 |
| Falhas repetidas | 24.279 | 42.808 |
| Falhas não repetidas | 12.632 | 12.350 |
| Planos avaliados | 49.724 | 98.093 |
| Execuções de rotas pelo ARP | 25.371 | 74.853 |
| Recuperações concluídas | 11.656 | 8.789 |
| Parede dos passos de decisão | 102,14 s | 123,25 s |
| Parede das coortes de recuperação | 111,36 s | 128,47 s |

A leitura seletiva dos checkpoints encontrou 35.592 IDs distintos na Fase 11, 96,4% das falhas, e 35.663 na Fase 12, 64,7%. A Fase 11 guardava uma fronteira diária. A Fase 12 guardava uma a cada dois dias. As memórias de falha por ator têm capacidade limitada. Os valores por motivo identificam um mínimo confirmado. [Auditor](../../../tools/audit/phase13-arp.ts)

| Motivo percebido | Fase 11 · falhas vistas | Fase 12 · falhas vistas | Fase 12 · atores distintos |
| --- | ---: | ---: | ---: |
| Falta de produto (`ITEM_UNAVAILABLE`) | 31.834 | 31.011 | 3.000 |
| Loja fechada (`SHOP_CLOSED`) | 1.650 | 4.621 | 2.562 |
| Rota bloqueada (`ROUTE_BLOCKED`) | 1.740 | 0 observadas | 0 observados |
| Falta de fundos (`INSUFFICIENT_FUNDS`) | 320 | 24 | 16 |
| Capacidade (`NO_CAPACITY`) | 48 | 7 | 6 |
| Motivo indisponível nos checkpoints | 1.319 | 19.495 | Sem contagem |

Os 35.656 IDs de stock, loja fechada e fundos retidos na Fase 12 apontam para a Action Foundation. A Fase 12 tinha um prazo de suspensão calculado a partir das tentativas da intenção, com máximo de seis horas. Lembrar o mesmo problema no ARP usava outro prazo, que podia chegar a 24 horas nas repetições. Substituir a intenção podia reiniciar as tentativas da fila enquanto o ator ainda tinha a memória do mesmo motivo e mercado. A Fase 13 usa a memória da falha real junto da suspensão no mesmo commit. A reobservação específica conserva a capacidade de antecipar a próxima tentativa. Uma compra paga confirmada pode acordar o objetivo alimentar pelo recibo da família, mesmo quando terminou e foi removida da fila. [Recuperação](../../../packages/simulation/src/recovery/engine.ts)

A agregação histórica fornece tempos inclusivos de parede. A série histórica não fornece CPU ou conclusão por causa exata. A instrumentação opcional da Fase 13 observa os comandos aceites e mede as decisões por causa do objetivo em execução. O relógio de CPU é fornecido pela ferramenta headless. As medições ficam fora do save. [Instrumentação](../../../packages/simulation/src/recovery/diagnostics.ts)

```sh
node --import tsx tools/audit/phase13-arp.ts \
  --phase11 /workspace/blackwater11-lots-runs/candidate-3000-30d \
  --phase12 /workspace/phase12-runs/3000-30d \
  --output /tmp/blackwater-phase13-arp-baseline.json
```
