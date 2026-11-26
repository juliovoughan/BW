# Auditoria de caminhos fora da fila

A compra de comida de residentes com a Action Foundation ativa alcança o mesmo contrato quando proposta pelo PNS, por objetivo pessoal e pelo ARP. As chamadas abaixo delimitam a adoção atual por produção, atividade ou API. [Teste de três origens](../../../tests/action12-runtime.test.ts) · [Compra canónica](../../../packages/simulation/src/actions/buy-food.ts)

| Caminho observado | Estado da migração |
| --- | --- |
| `PopulationEngine.updateCitizen` | Conclui refeição, trabalho, descanso e socialização das intenções ativas. A arrumação de alimento entre inventário pessoal e despensa ainda gera transferência direta validada em casa. |
| `AutonomyActions.execute` | Comida, aproximação, conversa simples e uso de posto podem entrar na fila. Descobrir vaga, pedir conselho, pedir emprego e trocar de contrato ainda chamam os serviços institucionais diretamente. A seleção de local de trabalho e a verificação de vaga continuam a ler edifícios e vagas atuais. A validação de conhecimento exigida para a compra já entra pelo percurso novo. |
| `executeRecoveryRoute` | Compra, refeição, descanso e deslocação usam pedidos. Descoberta e contratação após chegar ao emprego ainda passam pelos serviços existentes. |
| `SocialEngine.runRegion` | Encontros autónomos por região, rumores e conselho continuam a resolver pelo subsistema social. A conversa representativa da fila tem duração própria e é um percurso distinto. |
| `EconomyEngine` e `ObjectEngine` | Em `phase12`, a compra, o consumo e o uso direto de objeto por NPC exigem a fila. Os pontos de entrada históricos e do jogador continuam acessíveis nos respetivos modos. |
| `MobilityEngine.travel` | A criação de viagem pela API técnica ainda é direta. As aproximações da fundação usam a proposta do domínio de mobilidade com a alteração da fila na mesma transação. |
| `IndustryEngine`, `FoodExpiryEngine` e transporte de mercadorias | Processos autónomos do mundo seguem o scheduler e o resolvedor de domínio. |
| Controlos históricos | Em workloads até `phase11`, o código de rotinas, objetivos e ARP utiliza os caminhos anteriores. |

Referências. [População](../../../packages/simulation/src/population/engine.ts) · [Objetivos](../../../packages/simulation/src/autonomy/actions.ts) · [ARP](../../../packages/simulation/src/recovery/actions.ts) · [Sociedade](../../../packages/simulation/src/society/engine.ts) · [Economia](../../../packages/simulation/src/economy/economy.ts) · [Mobilidade](../../../packages/simulation/src/mobility/index.ts) · [Protótipo](../../../apps/game/src/main.ts)

O limite de fila e a prioridade são comuns às ações migradas. A suspensão por evidência imediata cobre stock, janela comercial e alterações de fundos nas condições implementadas. Falhas de rota e outros recursos usam retoma temporal. A autoria de pedidos equivalentes conserva a origem do primeiro, de modo que desistir num objetivo pessoal ainda pode deixar o pedido comum pendente se o prazo se mantiver. A integração das ações restantes precisa de regressões que cubram os seus produtores e efeitos concretos. [Contratos centrais](../../../packages/core/src/actions/model.ts) · [Revalidação](../../../packages/simulation/src/actions/engine.ts)
