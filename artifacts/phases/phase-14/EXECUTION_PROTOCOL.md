# Fase 14 — Protocolo de execução

Este protocolo aplica-se ao coordenador e aos agentes em todas as etapas. A fonte de escopo é o pedido da etapa e a autorização explícita do utilizador. A etapa seguinte começa mediante nova autorização, mesmo que a anterior esteja concluída. [Pedido 14.0, §2](14.0-audit/request-original.txt) · [Plano mestre](MASTER_PLAN.md)

## Abertura e progresso

1. Ler `PROGRESS.md`, `REQUIREMENTS.md`, `BLOCKERS.md`, decisões abertas e o handoff anterior. Registar autorização, SHA/branch, alterações preexistentes e estado inicial.
2. Confirmar IDs, dependências e critérios obrigatórios. Reservar a responsabilidade de ficheiros antes de trabalho paralelo. Preservar os IDs existentes, o histórico e a baseline.
3. Atualizar os documentos à medida que requisitos são investigados, implementados, verificados, bloqueados ou revistos. Antes de operações prolongadas, registar finalidade, IDs afetados, estado, comando, evidência, destino, checkpoints e procedimento de retoma.
4. Para ensaios, registar commit, workload, flags, seed, versão de ferramentas, ambiente, origem do estado, condições de comparação e códigos de saída. Guardar evidência bruta separada das conclusões. Tratar alterações funcionais descobertas em auditoria como trabalho sujeito à etapa autorizada.

## Falhas e interrupções

1. Registar a falha com comando, erro, tentativa, estado recuperável e requisitos afetados. Investigar a causa e formular a alteração material da próxima tentativa.
2. Depois de três abordagens materialmente diferentes sem progresso relevante, documentar bloqueio, evidências, alternativas e efeito no objetivo. Continuar requisitos independentes. Iterações com progresso demonstrável seguem a validação normal.
3. Em caso de limite de tempo, tokens, ferramentas, memória, disco ou orçamento, registar o último ponto confirmado, os itens pendentes e o comando de retoma. Preservar logs, manifests e checkpoints. Manter o estado incompleto onde os critérios ainda estão pendentes.
4. Para execuções interrompidas usar a causa comprovada pelo processo ou controlador. Preservar `INCOMPLETE` ou `NOT_RUN` quando a evidência se limita a esse estado.

## Evidência e encerramento

- Distinguir código existente, alcance pelo runtime, teste unitário, integração, resultado populacional e resistência. Ausência de evidência implica `NOT_VERIFIED`; um ensaio pendente recebe `NOT_RUN`. [Estados e requisitos](REQUIREMENTS.md)
- Para cada critério, apontar para código, teste e/ou saída correspondente à afirmação. Usar revisão e configuração exatas. Relatos históricos são fonte para reconstruir a comparação e mantêm a revisão de origem.
- Se um requisito mudar, documentar justificação, decisão, autorização quando aplicável e vínculo com eventual sucessor. Preservar critérios originais e estado anterior. Atualizar texto e inventário JSON juntos.
- Rever resultados, estado de todos os critérios obrigatórios, alterações e bloqueios. Registar `COMPLETE`, `PARTIAL`, `BLOCKED` ou `FAILED` para o objetivo. Gravar commit dedicado com artefactos proporcionais e entregar handoff. Encerrar na etapa autorizada.
