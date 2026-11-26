# Recomendações para a Fase 13

| Prioridade | Trabalho | Evidência, benefício e risco |
| --- | --- | --- |
| Alta | Medir a trajetória alimentar e de trabalho antes de adotar `phase12` como padrão | A fila acrescenta fronteiras temporais entre chegada e execução. Compare ensaios da mesma seed e calcule separadamente fome horária, refeições concluídas, trabalho e pernas de viagem. Priorize casos de oferta utilizável com compra ou refeição que chega tarde. |
| Alta | Concluir a migração de conhecimento por evento | A projeção lê incidentes de reposição recebidos, mas o runtime ainda não emite anúncios automáticos. Acrescente uma origem de conhecimento concreta para cada aviso e verifique escopo por ator, produto e instante. O risco principal é transformar uma reposição objetiva numa notificação omnisciente. |
| Alta | Completar os vínculos dos produtores com a execução | Contratação, conselho, encontros autónomos e arrumação doméstica conservam caminhos diretos. Migre um percurso de cada vez e preserve os efeitos e condições que cada serviço já valida. A autoria partilhada deve permitir remover um produtor sem descartar pedidos de outros. |
| Média | Validar os restantes sinais de reativação | O roteamento concreto concentra-se em stock, abertura e fundos. Reabertura de rota, alteração de compromisso e disponibilidade de alvo devem acordar somente as intenções que dependam desses sinais. Meça o efeito na frequência de tentativas antes de incluir novos eventos. |
| Média | Medir as filas antes de ampliar capacidade ou LOD | A representação é comum aos três cérebros e limitada a oito intenções. Compare planeamento com um pedido e vários, verifique a fração de intenções reaproveitadas e só depois avalie blocos abstratos, índices adicionais ou mudanças de capacidade. |
| Média | Verificar latência de ações opcionais sob carga sustentada | A ordenação é estrita por nível e não usa envelhecimento. Um ensaio com alterações frequentes de urgência pode distinguir espera legítima de inanição da fila. Preserve a precedência de ações vitais em qualquer ajuste. |
| Baixa | Prototipar a integração entre fila e CTS | A fila já pode fornecer intenções futuras ao CTS. Teste apenas cálculos reconstruíveis que mantenham a mesma decisão e hash com CTS e caches desligados. |

Fontes. [Migração](migration-report.md) · [Caminhos legados](legacy-bypasses.md) · [Conhecimento](knowledge-gate.md) · [Benchmark pareado](../../../tools/benchmark/phase12.ts)
