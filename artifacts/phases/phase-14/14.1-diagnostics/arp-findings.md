# Fase 14.1 — Falhas e retomas ARP

## Histórico

No mês histórico comparado, as falhas passaram de 36.911 na Fase 11 para 55.158 na Fase 12. As repetidas subiram de 24.279 para 42.808, uma diferença de 18.529 perante o aumento total de 18.247. As não repetidas caíram 282. Nos primeiros cinco dias do mesmo histórico, 15.547 das 17.168 falhas adicionais eram repetições pela definição do motor, cerca de 90,6%. A Fase 12 já tinha 9.892 falhas no dia 3, antes do pico de fome do quarto dia. A hipótese de predomínio de repetições foi confirmada nesse sentido. O histórico retém motivos para cerca de 64,7% da Fase 12, insuficientes para atribuir todas à mesma condição física. [Agregados históricos e limites](arp-analysis.json) · [Investigação 13](../../phase-13/arp-investigation.md)

## Replay com diário integral

| Indicador em cinco dias | phase12 | phase13 |
| --- | ---: | ---: |
| Falhas canónicas e observadas | 34.601 | 32.723 |
| Novas sequências de falha | 7.556 | 9.436 |
| Repetidas | 27.045 | 23.287 |
| Repetidas com mesma condição armazenada | 2.006 | 323 |
| Stock indisponível | 31.091 | 29.153 |
| Horário da loja | 3.510 | 3.570 |
| Atores distintos com falha | 2.954 | 2.975 |
| Intenções retomadas antes do prazo por observação do mercado | 16.987 | 13.305 |

Todos os eventos de falha dos braços foram reconciliados com os contadores por hora. O motor considera repetida uma falha não resolvida de mesmo ator, ação, motivo percebido e alvo, ainda quando muda a assinatura de condição. A assinatura do ARP não é uma medição independente do inventário ou da rota. Nesta janela, o diário ARP confirmou apenas razões de stock e horário. Orçamento, alcance e conhecimento foram observados também em cotações de detalhe, fora da contagem de falhas ARP quando a regra não as registou nesse motor. [Cobertura, motivos e exemplos](arp-analysis.json) · [Contextos de checkout](food/food-operation-cases.json)

Nos casos de stock com vínculos de intenção, o prazo da fila e o do ARP coincidiam em 13.068 de 31.091 casos de `phase12` e em todos os 29.153 casos de `phase13`. Para loja fechada, a abertura e o prazo do ARP são guardas diferentes. Uma retoma perante stock efetivamente observado pode anteceder o prazo. A sequência de estado, tentativa, resolução e débito está disponível no diário. Uma mudança de `nextAt` pode representar apenas a reconsideração de um objetivo. [Motivos e prazos](arp-analysis.json) · [Sonda dirigida de stock, conhecimento e pagamento](pilot-knowledge.json)

As melhorias de coordenação coincidem com menos repetições, mesmo com mais sequências novas. O impacto exato de cada mudança e a existência de tentativas prematuras sem evidência legítima permanecem `NOT VERIFIED` fora dos casos dirigidos.

## Intervenção dirigida

Foi clonado o mesmo estado `phase12`, no mesmo balcão sem stock, com três falhas anteriores associadas àquele vendedor. O controlo confirmou a quarta falha no minuto 421 e produziu dois prazos, 451 na fila e 661 no ARP. Na variante diagnóstica, habilitar apenas a preparação conjunta da falha fez ambos os prazos ficarem em 661. O motivo, a identidade do pedido e a repetição eram iguais. A diferença de oportunidade de nova tentativa foi isolada com stock, saldo e invariantes conservados. O teste não mede quanto dessa mudança explica o volumoso histórico da Fase 12. [Prova dirigida](arp-intervention.json) · [Comando](../../../../tools/audit/phase14-arp-intervention.ts)
