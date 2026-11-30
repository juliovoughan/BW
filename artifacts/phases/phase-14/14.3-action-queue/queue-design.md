# 14.3 — Fila de ações heterogéneas

A etapa foi autorizada em 30 de novembro de 2026. A diretiva e os adendos GPT estão em `7ef03ae6bb00ef5948d28faab71b081b4cb9b212`. O checkout de partida estava limpo. `git diff --exit-code c9aae26 HEAD -- packages apps tsconfig.json package.json package-lock.json` confirmou a árvore de produção e as dependências do runtime da 14.2. [Diretiva](../../../../Diretiva%20Claude%202) · [Handoff anterior](../14.2-stabilization/handoff-14.3.md) · [Protocolo](../EXECUTION_PROTOCOL.md)

## Admissão e resultados sob pressão

O resolvedor confirma o efeito de uma ação e o seu resultado terminal na mesma transação. Um objetivo ativo ou suspenso que ainda tem o `referenceId` daquele resultado no passo atual possui uma referência até avançar o passo, limpar a referência ou terminar o objetivo. Um pré-requisito ou relação pai/filho guardada na fila mantém as proteções do grafo atual. O reconhecimento pelo objetivo é observável no estado portátil do passo e do objetivo. Quando a última referência acaba, a poda normal pode retirar o resultado numa escrita posterior da fila. Um resultado acabado no minuto atual continua visível para os leitores desse minuto. [Retenção original](../14.2-stabilization/queue-retention.json) · [Auditoria](../14.0-audit/canonical-derived-audit.md)

Ao preencher a fila de `phase13`, preferir excluir o mesmo terminal que a admissão antiga excluía se estiver livre. Se um resultado precisar de ficar para um objetivo e não existir terminal excluível, o novo pedido pode ocupar uma das oito vagas de ação. A fila pode transportar até oito resultados adicionais, limitados pelo número máximo de objetivos persistentes. O resultado conserva o seu ID, estado e forma. O limite total inclui a janela entre reconhecimento e poda. Se todas as vagas estiverem de facto ocupadas por ações, continuam aplicáveis as regras de capacidade e prioridade atuais. O limite não aumenta para workloads históricos.

O esquema v1 continua a usar os mesmos campos. Saves válidos anteriores não exigem migração, e novos saves acima do antigo limite de oito registos precisam do leitor atualizado. O scheduler não ganha tarefas para a poda. O volume fica limitado também quando o ator fica sem novas escritas.

As duas fronteiras serão verificadas com compra real, uma depois de débito e posse e antes de o objetivo reconhecer o resultado, a outra depois de reconhecer e antes de podar. Após o restauro em processos novos, medir o ID, débito, transferência, avanço do objetivo e hash dos ramos equivalentes. Onde o reparo alterar o controlo, localizar a primeira diferença e verificar a convergência depois da poda.

## Planeamento proposto

A Utility AI continua a escolher o próximo comportamento e PNS continua a produzir o pedido alimentar e o respetivo momento. Na profundidade comportamental 1, a fronteira atual preserva todos os pedidos atuais que a política 14.2 submeteria. Esta fronteira pode conter simultaneamente uma intenção da rotina e uma de PNS. Truncá-la a um pedido alteraria a política de controlo.

As profundidades comportamentais 3 e 5 poderão acrescentar passos condicionais obtidos dos mesmos produtores. Usar uma janela de trabalho já conhecida e próxima, tal como o percurso existente de preparação de turno, ou uma proposta PNS com início futuro. Preparar aproximações como filhos instrumentais das ações selecionadas. A preparação não reserva um trajeto nem executa uma compra futura. Quando o filho precisar de ser admitido, reutilizar o pedido com o ID real do pai e conferir alcance, destino e restrições no dispatcher. O resultado de qualquer previsão continua sujeito às validações físicas existentes.

Os pedidos admitidos, IDs, dependências, suspensões, execução e efeitos do resolvedor permanecem canónicos. Os passos antes da admissão são descartáveis e reconstruíveis. Trabalho futuro, metas e compromissos conservam os seus proprietários atuais. A experiência seleciona a profundidade comportamental por configuração de sessão, explicitada no manifesto e reaplicada no restauro. A configuração normal conserva a política 1.

A experiência limita pedidos condicionais pelo custo em passos, contando a aproximação quando prevista. Uma futura compra PNS pode ocupar uma vaga livre e não altera a prioridade de um pedido já admitido antes da sua janela. Ao despachar um turno admitido antes do início, a fila confere o contrato atual e o perigo local antes de criar ou iniciar a aproximação. Um horário alterado no mesmo local invalida o roteiro antigo. A duração curta de produção continua a exigir a oportunidade observável no local de trabalho.

A profundidade computacional 1, 3 ou 5 controla quanto trabalho puro se conserva; nunca trunca os pedidos selecionados pela política. A memoização de passos heterogéneos usa identidade estável e dependências locais, incluindo janela de trabalho, oferta PNS ou alvo de aproximação. Uma assinatura modificada volta a preparar apenas o passo dependente. Um passo independente preserva a mesma identidade, ordem e decisão, com o mesmo RNG confirmado. Mudar capacidade, desligar ou limpar a memoização exige que o save portátil coincida sob a mesma política.

O rastreio começa num mundo sem pedidos semeados pelo teste. Regista o passo derivado, a sua reutilização numa decisão posterior, a admissão com ID canónico e os estados de execução. O denominador é o número de decisões observadas. As reutilizações de janelas do trabalho da 14.2 ficam à parte.

## Validação e limites

Os critérios exigem igualdade exata em modo equivalente, com a exceção causal e localizada de QUEUE-004 definida no adendo 8.1. O controlo arquivado tem hashes portáteis dos cinco casos de 300 residentes e da seed urbana de 3.000. Os ensaios desta etapa serão sequenciais. Os tempos da 14.2 têm condições distintas e servem unicamente como contexto de capacidade. A análise preservará dinheiro, alcance, horários, alimentação, FEFO, ARP, posse e conhecimento do ator.

O volume tinha 1.625.423.872 bytes disponíveis na abertura. Os artefactos de simulação ficam em `/workspace/phase14-runs/14.3`; o Git recebe relatórios, provas compactas e comandos. A matriz preserva margem para cada checkpoint e retoma com o mesmo runtime e configuração.
