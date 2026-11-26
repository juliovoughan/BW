# Contratos de ação

Um `ActionRequest` especifica ator, tipo, origem, nível de prioridade e pontuação. Alvo, destino, quantidade, exigências temporais, finalidade de movimento e vínculos de dependência são opcionais. A admissão atribui ID determinístico por ator, estado, política de interrupção e contador de tentativas. `Simulation.actions.request` recebe pedidos para residentes em `phase12`. `inspect` devolve cópia para leitura. [Tipos](../../../packages/core/src/actions/model.ts) · [Porta de pedidos](../../../packages/simulation/src/actions/requests.ts) · [Runtime](../../../packages/simulation/src/runtime.ts)

| Tipo | Pré-condição no início | Resolução |
| --- | --- | --- |
| `buy-food` | Mercado conhecido e aproximação quando necessária | Caixa, HBP, FPS, preço, horário, FEFO, stock e capacidade produzem a mesma compra atómica para as três origens migradas |
| `eat` | Refeição própria utilizável até ao fim, que pode justificar aproximação a casa | Consumo FEFO e redução da fome pelo valor nutricional efetivo |
| `travel` | Alvo físico e rota viável | O serviço de mobilidade valida custo, disponibilidade, progresso e chegada |
| `work` | Contrato, posição e janela do turno | A rotina de trabalho existente contabiliza os minutos, o pagamento e as evidências |
| `rest` e `shelter` | Residência ou estado local compatível com o contrato | Atividades temporizadas e atualização de necessidades pela população |
| `socialize` | Alvo presente ao alcance no início, ainda que a aproximação tenha usado uma posição lembrada | Rotina de interação temporizada com efeito relacional quando o alvo continua elegível |
| `use-object` | Objeto e ação de objeto existentes, alcance, reserva e requisitos do serviço | O motor de objetos confirma a utilização com a alteração da mesma fila |

As pré-condições físicas são codificadas por tipo em torno do despacho comum. Os tipos de ação têm ramificações explícitas dentro do executor e usam os serviços de domínio especializados. [Despacho e fim](../../../packages/simulation/src/actions/engine.ts) · [Atividades temporizadas](../../../packages/simulation/src/actions/routine.ts) · [Compra](../../../packages/simulation/src/actions/buy-food.ts) · [Objetos](../../../packages/simulation/src/objects/engine.ts)

A compra consulta o preço real e a capacidade financeira no balcão. Se a venda for aprovada, o resolvedor aplica dedução financeira, movimento dos lotes, resumo doméstico e conclusão da intenção na mesma proposta. Uma venda concorrente que esgote o recurso antes da resolução impede a transação. As APIs diretas de compra e consumo recusam pedidos de NPCs em `phase12`. A API de utilização de objetos exige a transação de início da fila para estes atores. [Economia](../../../packages/simulation/src/economy/economy.ts) · [Objetos](../../../packages/simulation/src/objects/engine.ts) · [Validação do domínio](../../../packages/core/src/economics/resolver.ts) · [Regressões de compra](../../../tests/action12-trade.test.ts)

Todos os tipos da tabela usam estado de intenção, nível de prioridade, validação da fila, resolvedor e persistência se estiverem pendentes. A validação de conhecimento aplica-se à descoberta do mercado e à seleção de um contacto. Casa, trabalho e inventário próprio são dados do ator. A suspensão por stock ou fundos está verificada para compra e os tipos de validação do núcleo cobrem outros motivos. Um erro físico pode terminar em falha em ações como refeição e interação indisponível. [Contrato comum](../../../packages/core/src/actions/queue.ts) · [Tratamento por tipo](../../../packages/simulation/src/actions/engine.ts)
