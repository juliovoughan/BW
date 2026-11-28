# Etapa 14.1 — Adendo de execução

A Etapa 14.1 está autorizada para diagnóstico comportamental. O armazenamento, a validação integral dos checkpoints usados, o runner retomável e o piloto fazem parte da etapa. A estabilização fica reservada para a Etapa 14.2.

## Ordem de trabalho

1. Preflight de disco e preservação das fontes. Documentar qualquer ação de limpeza antes de a executar. Usar 2 GiB livres como mínimo operacional, com margem proporcional aos checkpoints e diários.
2. Restaurar integralmente os checkpoints usados, verificar hash portátil e metadados e testar avanço no percurso nativo ou de migração. Os checkpoints sem uso previsto ficam fora desta verificação.
3. Fornecer runner retomável para `phase13`, com população e duração configuráveis, série horária, viagens, alimentação, ARP e proveniência.
4. Validar o piloto pequeno com compras, movimento e retoma; confirmar todos os campos aplicáveis, a retoma em processo separado e a igualdade de hash com a observação desligada.
5. Executar o par `phase12` e `phase13` com 3.000 residentes até ao fim do quinto dia e guardar séries e checkpoints.
6. Decompor as viagens por finalidade, origem, jornada/pernas, trabalho, casa, social, recuperação, utilidade, falha, repetição e consolidação.
7. Relacionar necessidade, previsão, intenção, cotação, deslocação, compra, inventário, refeição e fome. Reproduzir a diferença de três porções versus uma com condições verificadas.
8. Decompor falhas ARP por condição e razão, incluindo repetições, despertares antes do prazo, stock, horário, orçamento, distância, conhecimento e rota.
9. Executar intervenções controladas que sustentem as relações causais propostas.
10. Entregar relatório causal e handoff 14.2 com estado de cada hipótese e origem da evidência.

## Campos e conclusão

Identificar ator, intenção, fonte, propósito, prioridade, relações pai/filha, viagem, quantidades prevista/cotada/adquirida e cobertura física ou apenas planeada. Ligar orçamento, dinheiro, horário, lotes/validade, stock físico e informação recebida pelo ator. Para o ARP guardar ocorrência, motivo, tentativa, `retryAt`, retoma e resultado. A observação não participa na decisão nem transmite factos aos atores.

A conclusão exige replays reproduzíveis e série horária completa, atribuição de deslocações, cadeia alimentar correlacionada, diário ARP com cobertura explícita, intervenções e distinção entre causas demonstradas e hipóteses. Conclusões por demonstrar ficam `NOT VERIFIED`. A autorização atual termina com o handoff da Etapa 14.2. [Plano mestre](../MASTER_PLAN.md)
