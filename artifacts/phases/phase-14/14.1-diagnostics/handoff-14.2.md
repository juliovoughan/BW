# Handoff para 14.2 — Food & Recovery Stabilization

A Etapa 14.2 requer autorização própria. Conservar a referência de runtime `2509b76e…` e a reprodução emparelhada `phase06-endurance-v1` com 3.000 residentes e 120 horas. Os dois braços oficiais restauraram integralmente os checkpoints finais. Os ficheiros brutos ficam em `/workspace/phase14-runs/14.1`. Os comandos e as configurações estão nos documentos associados. [Manifesto](official-manifest.json) · [Hashes após restauro](official-restore.json) · [Runner](runner-procedure.md)

## Evidências para a decisão de estabilização

- O pico de `phase12` no dia 4 foi reproduzido, com 29.096 de 72.000 observações de fome armazenada ≥90. O perfil mostra muitas compras de três porções e períodos prolongados sem alimento no retalho regional. Dentro de Wetland, a maior parte da fome crítica permanece nos dois braços. Fora de Wetland, a diferença é dominante. [Séries de fome e compras](food/food-analysis.md) · [Regiões](food/regions-day4.json)
- A maioria das pernas adicionais foi para compras. Houve mais chegadas com compras associadas e menos chegadas com falha de stock/horário associada. Usar primeiro movimento e ligações ao resultado ao avaliar uma alteração de estratégia. [Viagens históricas e oficiais](travel-analysis.md)
- O arquivo histórico confirma a maior parte do aumento ARP na categoria canónica de repetição. No cenário dirigido com a mesma falha e origem, os prazos fila/ARP eram 451/661 antes da confirmação conjunta e 661/661 depois. O diário da execução oficial separa evento de retoma, tentativa e resultado e conserva 100% das falhas registadas. [Diário ARP](arp-analysis.json) · [Intervenção de prazo](arp-intervention.json)
- A experiência da regra de checkout interveio apenas num gate PNS numa cópia descartável da engine. Usar o relatório causal para decidir a política a testar. A via convencional e as opções vigentes continuam disponíveis no checkout principal. [Método e fontes](intervention-procedure.md)

## Aceitação sugerida para 14.2

1. Reproduzir cada falha escolhida no menor caso que conserva prazo, stock, propriedade, validade, exigência de conhecimento, orçamento, prioridades e condições ambientais relevantes.
2. Fixar quantidade explícita e qualitativa como casos separados. Verificar previsão, lote FEFO, caixa suficiente, propriedade antes da refeição, compra/consumo e pagamentos únicos. Confirmar que alimento planeado não passa a posse física.
3. Testar o prazo e a observação causal na mesma intenção. Verificar as retomas justificadas por observação local, a manutenção perante notícia irrelevante e a validação física no balcão. Abertura comercial e tempo de recuperação conservam a sua semântica.
4. Repetir os braços afetados com a mesma seed e amostragem horária. Comparar dia 4, subida ao dia 5 e deslocações úteis. Conservar as medidas de conservação, restauro e determinismo e o histórico das execuções.
5. Tratar como hipóteses as atribuições de longo prazo e o efeito de uma mesma condição física em falhas antigas sem dados. O ajuste universal da fila, a promoção de workload padrão e os restantes bypasses pertencem às etapas que os inventariam. [Requisitos](../REQUIREMENTS.md) · [Plano](../MASTER_PLAN.md)

## Resultado da intervenção e risco imediato

A revalidação PNS no balcão, isolada a partir do checkpoint do dia 2, reduziu de 40,41% para 22,63% a fome crítica horária do quarto dia. Os efeitos reais de três e uma porções foram confirmados no mesmo estado anterior à compra. Priorizar a regressão de quantidades e de acesso no balcão e medir também os custos indiretos. Nesse dia, a intervenção aumentou as idas físicas às compras de 4.327 para 4.798 e as falhas ARP totais de 9.875 para 11.262, embora baixasse as repetidas de 7.350 para 6.044. A avaliação de alterações posteriores deve incluir ambos os indicadores. Atribuições a outros mecanismos devem permanecer condicionais até a uma intervenção equivalente. [Experiência](checkout-findings.md) · [Relação com a Fase 13](goal-summary.md)
