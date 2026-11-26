# Migração de produtores e saves

| Produtor ou ação | Antes | Em `phase12` |
| --- | --- | --- |
| Rotina e Utility AI | Escolha, atividade e deslocação partiam da atualização da população | A intenção selecionada é publicada na fila. O fecho temporizado e as alterações de necessidades ainda usam o motor da população em transação com a fila |
| PNS | Previa e podia gerar compra ou deslocação | Pede `buy-food` e pode indicar a próxima janela prevista |
| Compra de objetivo pessoal | O executor de objetivos podia invocar compra e deslocação | Envia `buy-food` ao contrato comum. A progressão observa a comida efetivamente possuída |
| ARP alimentar | Escolhia e executava na mesma rota de recuperação | Pede compra, refeição ou descanso e recebe a evidência das falhas físicas aplicáveis. O nível de recuperação continua limitado a 4 ou 5 |
| HBP e FPS | Avaliados nos lugares de abastecimento que os integravam | A compra encadeada usa os dois no balcão. O HBP também pode impedir a aproximação quando o orçamento disponível é zero |
| Trabalho e descanso da rotina | Transição direta da atividade | A fila inicia a atividade, com tempo e condições do contrato de domínio |
| Convívio de objetivo pessoal | Encontro imediato pela sociedade | Pedido `socialize` temporizado quando o contacto é conhecido e pode ser observado |
| Prática num posto de trabalho | Uso direto do objeto pelo objetivo | Pedido `use-object` e conclusão pela ação de objeto real |

Fontes de execução e compatibilidade. [População](../../../packages/simulation/src/population/engine.ts) · [Objetivos](../../../packages/simulation/src/autonomy/actions.ts) · [Recuperação](../../../packages/simulation/src/recovery/actions.ts) · [Executor](../../../packages/simulation/src/actions/engine.ts)

O mundo guarda uma fila opcional versão 1 por residente. A validação ocorre no resolvedor e no carregamento. A fila nova contém intenções, identificadores, vínculos, estados e tempos. Os índices de coortes e assinaturas são reconstruídos ao abrir a simulação. O save portátil preserva também o RNG e as tarefas pendentes. O checkpoint usa o armazenamento segmentado existente. [Validação](../../../packages/core/src/actions/validation.ts) · [Carregamento](../../../packages/simulation/src/runtime.ts)

Um save da Fase 11 pode abrir no workload original ou ser explicitamente atualizado para `phase12`. O processo traduz atividade em curso, uso de objeto e espera de compra já confirmados. A espera preserva o minuto de falha e o momento de retoma. Os objetivos pessoais conservam plano e cursor e podem pedir a ação comum na próxima avaliação elegível. A migração não precisa de criar intenções para cidadãos ociosos. [Migração da fila](../../../packages/simulation/src/actions/migration.ts)

O teste de continuidade restaura uma abordagem ativa a partir de save portátil e checkpoint. Em seguida compara o resultado de avançar de uma vez e em blocos. A regressão de migração verifica tempo, dinheiro, lote e espera de uma compra suspensa. [Testes de persistência no runtime](../../../tests/action12-runtime.test.ts)
