# Handoff para a Etapa 14.4

A Etapa 14.3 concluiu os quatro requisitos da fila e a matriz de 33 braços. A próxima abertura requer autorização explícita. A revisão experimental de código é `f3ef873d62b53a4abad587304451ba65291a0326`. A política de equivalência usa profundidade comportamental 1. Os níveis 3 e 5 são opções de sessão para a comparação experimental. [Revisão](review-for-claude.md) · [Matriz](matrix-status.json) · [Plano mestre](../MASTER_PLAN.md)

## Fronteira de persistência

`ActionSequencePlanner` conserva pedidos preparados, abordagens e provas de entradas locais em memória. Os pedidos ainda por admitir são reconstruíveis. Os IDs admitidos, os compromissos, as suspensões, as dependências canónicas, a execução, o RNG e o scheduler fazem parte do save. A configuração experimental é reaplicada pelo anfitrião no restauro. O formato portátil continua na versão atual. O limite de leitura atualizado permite os resultados adicionais protegidos em filas de `phase13`. [Desenho da fila](queue-design.md)

A referência de um objetivo ativo ou suspenso protege o resultado terminal até o objetivo avançar, retirar a referência ou terminar. A poda seguinte pode então remover o resultado, com consideração pelos leitores do mesmo minuto. O efeito de compra, o resultado e o dinheiro permanecem sujeitos à transação canónica. Tratar os resultados confirmados como dados que o cache pode projetar sem os possuir. [Prova de duas fronteiras](retention-checkpoints.json)

## Pontos de integração

- `packages/simulation/src/actions/sequence.ts` contém as chaves locais, a capacidade computacional e o estado residente descartável.
- `packages/simulation/src/actions/derived-cache.ts` contém a memoização de janelas de trabalho e a experiência já existente com armazenamento Turn Cache do BCCS.
- `packages/simulation/src/actions/engine.ts` confere os alvos, prioridades, pré-condições físicas e retoma antes da execução. `packages/simulation/src/runtime.ts` liga as caches ao orçamento de memória.

Usar a prova canónica da 14.3 ao ligar armazenamento de ações e rotas aos adaptadores existentes. O plano mestre atribui à 14.4 a leitura seletiva, invalidação, limpeza, limites, rotação e recuperação de cache corrompida, incompatível ou sem espaço. As provas de avaria devem exercitar o caminho real e verificar a paridade antes e depois do restauro. [Auditoria do BCCS](../14.0-audit/cache-audit.md) · [Requisitos CACHE-001 a 003](../REQUIREMENTS.md)

## Regressões a conservar

- Reproduzir a sequência autónoma de refeição, deslocação e trabalho por IDs, incluindo a aproximação reutilizada que o executor realmente despachou. [Rastreio](sequence-trace.json)
- Repetir a equivalência portátil em política fixa com a cache ativa, limpa ou desligada. O modo de referência tem 175 fronteiras iguais nos braços pequenos e oito no braço urbano. [300 habitantes e retoma](matrix-small-and-restart.json.gz) · [3.000 habitantes](urban-b1-equivalence.json)
- Descartar ou perder a cache enquanto existe uma ação admitida, com futuras intenções e compromissos. Verificar bytes, RNG, scheduler, efeito económico singular e chegada única após retoma. [Restauro pago](sequence-30-replay.json) · [Restauro de 300](sequence-300-replay.json)
- Preservar orçamento, alcance, FEFO, conhecimento adquirido, limite explícito de compra e revalidação PNS. Manter a distinção entre saldo, reserva e posse, bem como o prazo causal de suspensão ARP. [Contratos da 14.2](../14.2-stabilization/handoff-14.3.md) · [Testes da 14.3](checks.log)

Na avaliação de desempenho, comparar CPU e RSS dentro da mesma política e conferir as janelas de execução. Os artefactos medem separadamente a sequência e a cache anterior de janelas de trabalho. O contador de bytes residentes da sequência é uma estimativa do conteúdo memoizado. [Metodologia e retoma](reproduce.md)
