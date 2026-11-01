# Vida, economia, objetos e criação

Estas APIs pertencem à engine e funcionam em Node sem DOM ou PixiJS. O painel Vida serve apenas de bancada de testes.

```ts
const sim = createSimulation({ seed: 'cidade', population: 100, creation: {
  mode: 'custom', name: 'Riley', age: 28, scenarioId: 'worker',
  appearance: { gender: 'nonbinary', hairStyle: 'short', face: 'oval', skin: 0xe0b58d, hair: 0x302c2a, shirt: 0x5b7996 },
  extraTraitId: 'patient',
} });
// Alternativa: creation: { mode: 'challenge', challengeId: 'first-paycheck' }
sim.applyForJob(buildingId); // vaga de entrada: exige vaga, proximidade e desemprego
sim.applyForJob(buildingId, 'qualified-service'); // também exige serviço nível 2
sim.buyGoods(buildingId, 'bread', 1);
sim.useObject(objectId, affordanceId); // inicia e avança até completar ou interromper
```

`objects.available(actorId, objectId)` devolve ações elegíveis. `objects.use` inicia sem avançar o relógio; permite save a meio e simulação WEGO concorrente. `objects.cancel(actorId, cause)` interrompe; a causa padrão é `system`, enquanto `Simulation.cancelAction()` declara cancelamento voluntário do jogador. `Simulation.useObject` é o wrapper de conveniência para o jogador. Um participante tem uma ação ativa e cada objeto uma reserva exclusiva. Não pode caminhar enquanto a ação decorre; cancelar primeiro. Permissões de residência, contrato, alcance, turno, bens e fundos são verificados antes da reserva.

As definições dos objetos estão em `packages/simulation/src/objects/definitions.json`. A comida fica reservada através de débito no início; cancelar a refeição devolve os bens e não reduz a fome. A morte também devolve comida preparada. Efeitos não alimentares e salários são proporcionais ao tempo em interrupções. Taxas de acesso, quando configuradas, são cobradas ao iniciar e não reembolsadas. Terminar a ação e aplicar consequências faz parte de uma proposta atómica; IDs impedem pagamento duplo.

O catálogo económico define pão, farinha, água e uma receita explícita. Mercados compram matéria-prima do inventário finito do mundo e pagam à tesouraria; pão é produzido consumindo farinha. Preços respondem à disponibilidade. Compras transferem dinheiro e bens na mesma proposta. NPCs consomem stock doméstico e compram regionalmente quando necessário; sem bens ou fundos, a fome não desaparece. A deslocação logística dos bens não é simulada nesta versão.

Contratos definem empregador, salário por minuto e turno, incluindo turnos noturnos. Só minutos de sobreposição geram salário; o empregador não pode pagar mais que o saldo. Ao demitir um NPC, o trabalho acumulado é liquidado e as ligações de emprego são atualizadas atomicamente. Há uma função de entrada e outra que exige serviço nível 2, declaradas em `economy/roles.json`; ambas pagam 25 cêntimos/minuto nesta demonstração. O nível é verificado na candidatura; baixar de nível não despede automaticamente. Contas recorrentes cobram o que existe e guardam o restante em dívida. Obrigações de falecidos ficam preservadas para futura herança, sem cobrança ativa.

Os cidadãos gerados já têm empregos coerentes e cumprem os contratos autonomamente. A procura de um novo emprego usa a API de candidaturas; ainda não existe um planeador autónomo de carreira para NPCs desempregados. Os bens alimentares são inventários individuais, não um frigorífico compartilhado de toda a família.

Salários são limitados aos fundos disponíveis do empregador. Um sistema de dívidas salariais, insolvência e recuperação de empresas fica pendente. Os contadores de desafios e a fila de evidências de desenvolvimento são persistentes e separados do log de observações: compactar textos antigos não apaga progressão.

Criação usa schemas estritos e JSON em `packages/content/src/creation`. Há cenários sem morada, recém-chegado, trabalhador e herdeiro. Dotações monetárias são atribuídas apenas na geração. Condições de cenário são obrigatórias; permite-se zero ou um traço livre distinto, exclusivamente de personalidade. Antecedentes, reputação local, competências e marcos têm componentes próprios. Desafios têm personagens fixos e rejeitam campos de personalização. Todos os humanos têm pelo menos 18 anos. Aparência é um componente serializável; a arte provisória só apresenta parte dessa informação.

Desafios avaliam transações reais, bens, emprego, necessidades, flags e ações. Progresso concluído não regride. Os dois desafios económicos têm objetivos executáveis; mestria mágica é declarada indisponível e não pode ser iniciada. Recompensas concedem marcos persistentes. Trabalho, leitura e interação social produzem evidências para competências e personalidade; trabalho também produz reputação institucional local. A aquisição de personalidade exige dias distintos e não um número de repetições na mesma sessão. Ver regras, efeitos e limites em [DEVELOPMENT_ENGINE.md](DEVELOPMENT_ENGINE.md).

`WorldState.life` é uma extensão opcional com versão própria, agora na versão 2. O parser continua a aceitar saves originais. `Simulation.fromSave` inicializa uma extensão ausente uma só vez, preservando nome, idade, posição, necessidades, dinheiro, relógio e streams RNG anteriores. Esse bootstrap acrescenta inventários finitos, perfis, fixtures, vagas e uma residência/conta de arrendamento para o jogador, com um registo explícito. Saves de vida 1 migram os traços e competências para o componente de desenvolvimento, sem novas dotações nem tarefas duplicadas. Dados desconhecidos são preservados como legados, sem efeitos.

Caches e definições executáveis não são dependências gráficas. O estado guarda stocks, preços, contratos, despesas, reservas, ações, perfis e progresso; a fila guarda as conclusões pendentes. Testes comparam o save completo após retomada a meio de uma ação.
