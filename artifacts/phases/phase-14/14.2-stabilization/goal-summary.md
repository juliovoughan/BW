# 14.2 — Food & Recovery Stabilization

As 14 execuções concluíram 2.016 horas pós-origem. Os sete pares passaram em 124 verificações numéricas, sem exceções. Os quatro checkpoints urbanos finais foram restaurados com igualdade exata de SHA-256, bytes, relógio e invariantes. [Estado por braço e gate](matrix-status.json) · [Restauros urbanos](urban-final-readback.jsonl) · [Relatório para revisão](review-for-claude.md)

**Validação técnica COMPLETE em 30 de novembro de 2026.** A candidata histórica reproduziu o SHA-256 portátil do dia 5 após restauro separado do dia 4 e 24 horas de avanço sem observador. [Replay de 3.000 residentes](urban-candidate-day4-5-restart.jsonl)

A verificação final terminou com 776 testes em 121 ficheiros. TypeScript, validação de conteúdo e build também passaram. [Log](final-checks.log)

## Alterações

- Uma observação local já não acorda uma suspensão por stock em `phase13` se a primeira unidade FEFO vencer antes de completar um checkout e uma refeição imediatos. A regressão confirmou o prazo retido, a recuperação após stock utilizável, um único débito e preservação da validade. [Antes](fefo-before.log) · [Depois](fefo-after.log)
- Uma procura de local de trabalho sem resultado em `phase13` deixa a propriedade `targetId` ausente. O diagnóstico demonstrou que só a ordem dessa chave em 11 objetivos mudava o SHA do controlo após restauro. O teste de runtime corrigido mantém os bytes quando o objetivo descobre um alvo após retoma. [Diagnóstico](wetland/autonomy-order-proof.json) · [Teste](portable-order-after.log)
- A revisão da métrica de checkout liga recibos ARP `eat` a um checkout falhado pela coincidência única de ator, intenção, minuto, mercado e motivo. A agregação preserva os totais canónicos. [Antes](arp-link-before.json) · [Depois](arp-link-after.json)

## Comportamento observado

Na seed histórica, cidade, região e estado terminal reproduziram os indicadores do controlo. No dia 4 foram 16.077 de 72.000 observações críticas (22,33%), e no dia 5, 18.813 de 72.000 (26,13%). No dia 7 foram 9.259 de 71.984, com 307 de 2.984 residentes críticos no ponto terminal. As 51.848 falhas ARP, 38.253 falhas repetidas e 29.790 pernas físicas PNS de sete dias coincidiram. A segunda seed reproduziu os valores do respetivo controlo, incluindo 19.324 de 72.000 observações críticas no dia 5, 33.720 falhas ARP e 19.994 pernas PNS em cinco dias. [Matriz](final-matrix.json.gz) · [Série horária](final-matrix-hourly.jsonl.gz)

Em Wetland, a inundação impediu o acesso a despensas válidas e a lojas abastecidas. Na primeira hora após reabertura, 233 pessoas compraram um pão cada e esgotaram o stock. Dois retries focais sofreram concorrência real entre a observação e o checkout. A janela histórica de sete dias não atingiu o critério de recuperação de 24 horas abaixo de 10% para Wetland ou para a cidade. [Diagnóstico Wetland](wetland/README.md)

Os cinco pares pequenos conservaram os indicadores. Quatro seeds não tiveram fome crítica e a sensibilidade foi demonstrada em uma. A execução permite inferir ausência de piora nos cenários observados. O efeito do caso FEFO é verificado por teste dirigido, e os números agregados não demonstram ganho populacional. As condições de contenção e afinidade limitam inferências de desempenho, e o primeiro processo interrompido da candidata urbana histórica não deixou um pico RSS integral. [Método](metrics-method.md)

## Revisão e próxima autorização

A submissão reúne o material para GPT e Claude. A aprovação externa e a autorização da 14.3 pertencem ao utilizador. [Handoff](handoff-14.3.md)
