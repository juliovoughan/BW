# Fronteira canónica da Fase 13

| Informação | Autoridade persistente | Efeito da limpeza do cache |
| --- | --- | --- |
| Horário, emprego, objetivos pessoais e obrigações económicas | Contrato, objetivo ou obrigação existente | Nenhum |
| Compras aceites, bens, reservas efetivas, pagamentos e posições | Mundo e resolvedor | Nenhum |
| Pedido admitido para execução, espera por falha observada e passos ligados | Fila canónica de execução e memória do ARP | O executor continua com o mesmo ID, prazo e dependências |
| Viagem, trabalho, refeição ou uso de objeto em curso | Intenção ativa e respetivos campos de atividade, viagem ou objeto | A ação continua desde o progresso confirmado |
| Janelas de trabalho futuras para o planeador | Turn Cache de ações, derivável do contrato | Recriação local e determinística quando o ator voltar a decidir |
| Pontuação, estimativa de rota e opções descartadas | Cálculos no momento da decisão | Nenhum efeito no save |
| Resultado terminal ainda referenciado | Resultado na fila do ator, limitado a oito entradas totais | Preserva a verificação de pré-requisitos e a progressão de objetivos |
| Resultado terminal antigo e sem referências | Poda das entradas que perderam utilidade | Nenhum efeito sobre a transação original |

Uma previsão de janela de turno só se torna uma ação admitida se a Utility AI escolher trabalho e a proposta passar no resolvedor. Viagens passam à execução canónica quando o resolvedor aceita o débito aplicável e o percurso inicial. O MobilityEngine continua responsável pelo primeiro progresso físico. Compras no balcão são atómicas. As rotinas e os objetos reutilizam os seus campos de execução existentes, o que evita duplicar progresso numa segunda estrutura. Os resultados do instante corrente ficam disponíveis para os consumidores do Event Bus. A poda conserva resultados que ainda sejam pré-requisitos, pertençam ao passo atual de um objetivo ou impeçam a repetição imediata de uma alternativa de compra. [Fila e poda](../../../packages/core/src/actions/queue.ts) · [Executor](../../../packages/simulation/src/actions/engine.ts)

A migração explícita de `phase12` preserva os trabalhos já admitidos, incluindo pendências antigas cuja origem pode ser ambígua devido à deduplicação. Remove resultados terminais dispensáveis na cópia carregada. A profundidade da Fase 13 é uma opção de sessão e fica fora do save. A janela de turno canónica permanece no contrato. [Migração](../../../packages/simulation/src/runtime.ts) · [Planeador puro](../../../packages/simulation/src/actions/derived-plan.ts)

O save final da Fase 12 foi lido do checkpoint confirmado e reexportado para um SHA-256 independente. Os 368.700.066 bytes incluem 6.575.717 bytes atribuídos ao campo da fila e 170.564.004 bytes no ramo `world.society`. A diferença de conhecimento e memória perante a referência histórica foi de 115.662.318 bytes. Os dois saves pertencem a trajetórias diferentes. Estes valores localizam os bytes e permitem medir separadamente o efeito sobre as filas. [Atribuição exata](save-byte-attribution.json)
