# Fase 11 — compras suspensas e níveis de ação

O runtime `5f08b86` mantém uma compra suspensa por cidadão quando o balcão está fechado ou falta uma porção utilizável. Isso inclui stock vazio e a primeira porção a vender em FEFO quando esta expira antes do fim da refeição. A ficha conserva o mercado e a prioridade. A rotina volta a considerar a compra depois do prazo ou na primeira decisão em que observa stock utilizável com a loja aberta. A transação confirma horário, existência do produto e fundos quando o cidadão chega ao balcão. [Implementação](../../../packages/simulation/src/food/retry.ts) · [Fluxo de decisão](../../../docs/HOUSEHOLD_FOOD11.md#nova-tentativa-de-compra-após-falha)

Uma falta de stock começa com 30 minutos de espera padrão e cresce até seis horas nas falhas repetidas. Uma loja fechada pode usar a próxima abertura pública. Trabalho, descanso, refeições e deslocações já iniciados conservam a conclusão. A rotina, o ARP e o planeador de objetivos pessoais coordenam a atribuição da mesma compra. Uma compra confirmada ou uma refeição que satisfaça a necessidade pode retirar a ficha. O formato portátil e os checkpoints continuam a aceitar saves anteriores. [Casos de execução e persistência](../../../tests/phase11-food-retry.test.ts)

O catálogo partilhado organiza as ações em 1 fúteis, 2 sociais opcionais, 3 sociais importantes, 4 importantes e 5 vitais. Na Fase 11, os três cérebros e a ordem dos objetivos pessoais usam a categoria antes da utilidade nas suas decisões. Uma etapa de formação ou trabalho, por exemplo, fica acima de uma conversa opcional com score superior. A rotina mantém condições de elegibilidade, como a necessidade de comer e a disponibilidade de porções. Para o ARP continuam elegíveis exclusivamente os níveis 4 e 5, com urgência `HIGH` ou `CRITICAL`. [Catálogo](../../../packages/core/src/action-priority.ts) · [Regressões de prioridade](../../../tests/action-priority.test.ts)

## Replay de Wetland

O ensaio correu 24 horas lógicas numa cidade de 3.000 habitantes, das 07h do dia 7 às 07h do dia 8. Ambas as revisões partiram da seed `phase06-endurance-v1` e do mesmo checkpoint de 86.280.914 bytes, SHA-256 `e21a3f5aa39cabcca639a36a0e8329665d892b07560221af268dda1e0105822b`. A execução nova aprovou integridade, conservação de recursos e Event Bus. O resultado mede o conjunto da suspensão e da ordenação de rotinas nesta janela. [Comando](wetland.command.json) · [Log bruto](wetland.stdout.log) · [Referência arquivada](../phase-11-food-lots/wetland-candidate.json)

| Métrica nas 24 horas | Lotes antes da suspensão | Com suspensão e níveis |
| --- | ---: | ---: |
| Fome ≥90 nas observações em Wetland | 3.792 / 14.280 · 26,55% | 1.106 / 14.280 · 7,75% |
| Residentes de Wetland com fome ≥90 no fim | 158 / 595 | 0 / 595 |
| Chamadas bloqueadas com memória de falta de stock e prateleira aberta com alimento válido | 2.861 | 790 |
| Falhas comunicadas ao balcão com stock fisicamente vazio | 196 | 196 |
| Refeições observadas em Wetland | 874 | 1.190 |
| Vendas aceites em Wetland | 880 | 1.196 |
| Pernas de ida às compras em Wetland | 934 | 1.233 |
| Pernas pessoais aceites em toda a cidade | 11.889 | 12.668 |
| Falhas do ARP em toda a cidade | 1.793 | 1.981 |
| Novas unidades expiradas em Wetland | 0 | 0 |

Na nova trajetória, as 158 pessoas que atingiam fome crítica nas leituras horárias de Wetland já não estavam nesse estado na oitava leitura. O cidadão `npc-00723` observou a prateleira vazia às 07h32. A nova ficha ficou elegível às 13h32 e a rotina voltou a autorizar a tentativa às 14h05. O histórico do ARP continuava a registar 07h32 do dia seguinte. A observação da ferramenta sobre a prateleira é independente do conhecimento do cidadão. [Série horária](wetland-comparison.json) · [Rastreio focal](wetland.stdout.log)

O ensaio confirma menos tempo em fome crítica e mais compras e refeições nesta região. Também registou **779 pernas adicionais na cidade** e **188 falhas adicionais do ARP**. Os contadores de avaliação podem incluir várias chamadas do mesmo cidadão. A janela de um dia não estima os resultados mensais nem atribui as diferenças a uma única mudança. [Contadores e tempos](wetland-comparison.json)

## Verificação

Passaram **703 testes em 106 ficheiros**, TypeScript, catálogos e build. Os casos novos incluem reposição distante, antecipação por observação local, loja fechada, serviço de trabalho em curso, resolução por refeição própria, save portátil e checkpoint segmentado. A primeira suíte revelou que a fixture de objetivos pessoais usava 1.000 como prioridade inicial, acima do máximo do domínio de 100. A fixture corrigida preserva uma utilidade social superior no teste de ordenação. O ensaio independente em Chromium passou cinco verificações, incluindo refeição por objeto, IndexedDB e viewport móvel emulado. [Suíte completa](verification-final.stdout.log) · [Primeira execução](first-suite/verification.stderr.log) · [Chromium](browser-checks.json)
