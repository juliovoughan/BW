# Adaptive Recovery Planner — ARP

O ARP recupera de uma ação importante que realmente falhou. A Utility AI continua a escolher o desejo inicial; o ARP identifica um bloqueio percebido e procura uma sequência curta através dos serviços existentes. Não possui outro mundo, outro relógio ou três cópias de cérebro por cidadão.

## Elegibilidade

A classificação da ação é independente da urgência momentânea:

| Nível | Categoria | ARP |
| --- | --- | --- |
| 1 | Fútil: ler jornal, observar preços ou cenário | Não |
| 2 | Social opcional: conversa sobre clima ou dia | Não |
| 3 | Social importante: relação, negociação ou conversa com guarda | Não |
| 4 | Importante: deslocação, trabalho, uso essencial de objeto | Elegível |
| 5 | Vital/sobrevivência: alimentação, descanso e cuidados essenciais | Elegível |

`ActionFailure.level` é obrigatório. Marcar uma ação dos níveis 1–3 como `CRITICAL` não permite contornar o filtro. Entre as ações elegíveis, esta implementação só planeia falhas `HIGH` ou `CRITICAL`; `NORMAL` e `LOW` não disparam pesquisa causal. A classificação não cria ações médicas ou de higiene inexistentes.

O mesmo catálogo classifica tipos de ação de rotina, etapas de objetivos pessoais, encontros e ações de objetos. Em `phase11`, o nível tem precedência sobre a utilidade entre ações disponíveis na decisão da rotina e na ordenação dos objetivos pessoais. A utilidade resolve escolhas dentro do nível. Comprar uma reserva é nível 4 e procurar uma refeição necessária é nível 5. O nível de uma ação é separado da prioridade das tarefas internas do scheduler. A disponibilidade de um objeto continua a ser validada antes de listar as suas ações. [Catálogo de ações](../packages/core/src/action-priority.ts) · [Teste de ordem](../tests/action-priority.test.ts)

## Contratos e fluxo

O núcleo está em `packages/core/src/recovery/`: modelo serializável, classificação, pesquisa pura, validação e adaptação transacional. `packages/simulation/src/recovery/` projeta perceção, executa serviços reais e integra o scheduler.

1. Uma ação termina ou uma operação física é recusada.
2. O chamador cria `ActionFailure`, distinguindo `trueReason` de `perceivedReason`.
3. `recordRecoveryFailure` verifica nível, urgência e recibo de idempotência.
4. `RecoveryContext` contém estado próprio, observação local e informação recebida/crenças do cidadão.
5. `planRecovery` avalia requisitos com limites determinísticos de opções, nós, profundidade e tempo lógico.
6. O resolvedor confirma a memória e os subobjetivos através de `recovery.actor`/`recovery.stats`.
7. Cohorts de recuperação executam a rota escolhida no scheduler existente. A ação física volta a validar os recursos reais.

O motivo técnico não é persistido na memória cognitiva. Quando a causa não é observável, o registo percebido usa `UNKNOWN_FAILURE`, sem revelar o destino oculto. Uma falha regional de retalho não é, por si, prova de que o cidadão viu o stock de uma loja distante. Não ver uma oferta no contexto local também não demonstra a causa da falha: uma loja tecnicamente fechada pode continuar a ser uma falha desconhecida para o cidadão distante. `NO_KNOWN_PROVIDER` continua disponível para uma ausência de fornecedor efetivamente conhecida, mas não é inferido automaticamente dessa falta de observação.

## Rotas operacionais

| Rota | Operação real | Efeito permitido |
| --- | --- | --- |
| `consume-owned` | Inicia refeição normal de 20 minutos | O Population Engine consome uma unidade finita no término |
| `buy-known` | Desloca-se, valida compra e inicia refeição | Dinheiro e bens passam pelo resolvedor; comprar não reduz fome |
| `seek-known-job` | Viagem persistente, consulta local e candidatura existente | Pode celebrar contrato válido; não concede salário antecipado |
| `wait-payment` | Preserva o contrato e aguarda trabalho/pagamento normal | Esperar não cria dinheiro |
| `rest` | Aproximação à habitação própria e descanso normal | Não cria um serviço novo de saúde ou alojamento |
| `wait-provider`, `wait-route`, `wait-safe`, `wait` | Espera limitada | Não altera stock, rotas, clima ou contas |

As rotas de alimentação e rendimento ficam separadas. Um cidadão sem dinheiro pode continuar sem solução imediata e, em paralelo, procurar emprego conhecido. Uma vaga, pagamento, fornecedor ou caminho impossível pode continuar impossível. A recuperação não garante sobrevivência.

Não existem rotas fictícias de doação, subsídio, empréstimo ou roubo. Os encontros sociais existentes podem transmitir informação e alterar relações, mas não transferem alimentos por implicação. Vender bens ou pedir ajuda financeira exige primeiro um serviço real correspondente.

## Conhecimento e personalidade

A projeção usa inventário, caixa, emprego e remuneração em atraso do próprio cidadão. Lojas só entram pela observação próxima ou por opções anteriormente percebidas; ofertas remotas retidas não são atualizadas com stock ou preço global. Uma localização de emprego conhecida não prova vaga atual nem solvência da empresa. Candidaturas e compras podem falhar quando o cidadão chega.

O score inclui duração estimada, confiança, risco e coragem na escala existente 0–100. A projeção utiliza a personalidade efetiva evoluída pelo sistema de desenvolvimento, não apenas os atributos iniciais. Isso não implementa moralidade, orgulho, criminalidade ou ajuda social novas. As restantes dimensões de personalidade continuam a pertencer aos sistemas existentes.

## Memória, limites e reativação

Os defaults por cidadão são seis falhas recentes, um objetivo raiz compacto, três subobjetivos, oito IDs recentes e 24 opções de pesquisa. O objetivo raiz sobrevive às falhas secundárias e à poda do histórico, sem conservar uma árvore causal. A pesquisa usa no máximo 32 nós, profundidade quatro, horizonte imediato de 180 minutos e orçamento lógico de 10.080 minutos. Limites absolutos adicionais são validados. O grafo de requisitos é temporário; apenas a rota compacta escolhida é persistida.

`TRANSIENT` usa backoff curto; `ALTERNATIVE_AVAILABLE` favorece alternativas; `STRUCTURAL` conserva o bloqueio e evita uma compra sabidamente impossível. O backoff cresce com repetições de uma recuperação ainda não resolvida, até ao limite configurado. Uma ação realmente bem-sucedida encerra essa sequência: uma nova falha depois de concluir os subobjetivos começa com repetição um, conservando as memórias anteriores. Não se usa o total histórico de falhas como uma sequência ininterrupta.

A recusa de um alvo não bloqueia outro emprego ou fornecedor conhecido: o alvo recusado mantém o seu backoff e uma alternativa pode ser planeada no minuto lógico seguinte. Uma assinatura de condição percebida de 16 dígitos hexadecimais limita o estado necessário; não substitui a validação física do recurso. Dinheiro insuficiente continua a impedir a tentativa mesmo depois de expirar um timer. Comida efetivamente recebida pode permitir comer imediatamente, mesmo com caixa zero.

Reativação usa alterações relevantes de estado próprio, emprego, conhecimento, chegada ou ambiente local, sem broadcast cognitivo de stock remoto. Metadados de destinatários incluem efeitos aninhados reais do resolvedor, como refeição de funcionário ou transmissão observada; não adicionam cidadãos que não receberam a consequência/informação. `actorIds` contém apenas jogador/cidadãos válidos: o estabelecimento que recebe um pagamento não se torna um ator humano adicional nessa lista. Os cohorts derivados são reconstruíveis e limitados a 32 tarefas. Ações de objeto, rotinas válidas e viagens em curso são preservadas. Inspeção devolve cópia e não avança RNG, relógio ou tarefas.

Os budgets que determinam o resultado são lógicos. Tempos de CPU/parede são observados, mas não interrompem a pesquisa conforme a velocidade da máquina, porque isso mudaria o futuro determinístico.

## Ativação e compatibilidade

```ts
const current = Simulation.create({ workload: 'phase09', population: 100, seed: 'example' });
const control = Simulation.create({ workload: 'phase09', population: 100, seed: 'example', recovery: false });
const upgraded = Simulation.fromSave(phase06Save, { recovery: true });
const upgradedOlder = Simulation.fromSave(olderSave, { workload: 'phase09', recovery: true });
```

`phase09` inclui os sistemas da `phase06` e um componente opcional `world.recovery.version = 1`. O formato portátil externo continua na versão existente. Carregar um save antigo sem opção de upgrade conserva a ausência do componente e a inatividade do ARP. O upgrade explícito trabalha na cópia de entrada; não modifica o save fornecido. Ativar o ARP exige os sistemas urbanos de `phase06` (mobilidade, economia e sociedade). Saves `phase03`/`phase04` devem solicitar também `workload: 'phase09'`; ativar o componente sozinho não reconstrói silenciosamente a stack. Componentes desativados conservam a configuração persistida.

`sim.recovery.actor(id)` e `metrics()` são consultas técnicas. Contadores determinísticos ficam no componente; tempos medidos ficam fora do estado canónico. As duas caches computacionais continuam descartáveis e o CTS mantém-se desligado por padrão.

As revisões desta fase identificam mudanças nas regras e correções, sem alterar `recovery.version: 1`. A fonte final é `49f494c7653925e73d76541c1f987fc732b5c115`, fingerprint `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd` (184 ficheiros). Os resultados v1 `da2b19c` e intermédios `8d6742e` não certificam automaticamente esta revisão; ensaios com fonte diferente usam diretórios e manifestos próprios. Uma retoma exige a fonte e configuração registadas no ensaio correspondente.

Ao instalar os handlers durante o load, as tarefas de recuperação já presentes no scheduler são preservadas exatamente, incluindo `dueAt`, prioridade, sequência e payload. Um save interrompido pode legitimamente conter uma tarefa devida no instante atual; deslocá-la para `now + 1` alterava o futuro. A instalação só cria tarefas ausentes. O limite positivo de agendamento normal mantém-se nos novos wakes durante execução. Dois testes de interrupção falharam antes desta correção; 15 testes selecionados de restauro, journal, cache e integração passaram depois, e a suíte da revisão operacional passou 610/610 em 88 ficheiros. A suíte de fecho, com os testes do controlador, passou 615/615 em 89 ficheiros. Ver [a regressão e as provas](../artifacts/phases/phase-09/bugs.md).

## Pontos de entrada automáticos

- Refeição que efetivamente terminou sem conseguir consumir alimento: nível 5.
- Tentativa real de viagem da rotina recusada pela mobilidade: nível 4.
- Novo montante salarial em atraso observado depois de trabalho real e payroll efetivo: nível 4, `PAYMENT_UNPAID`.
- Falhas reais de subações de uma recuperação existente: nível da subação, preservando o objetivo raiz.

Sucesso de refeição, descanso, viagem ou rendimento só fecha o objetivo correspondente. Comer não resolve uma viagem bloqueada nem apaga uma dívida salarial independente.

Depois da primeira falha alimentar, uma opção de refeição ainda impossível pode ser retirada da elegibilidade dos três cérebros. Os scores e necessidades existentes continuam iguais; a Utility AI pode então escolher trabalho, descanso ou outra rotina válida. Essa filtragem é uma mudança de comportamento intencional. CTS permanece desligado por padrão; uma decisão com refeição bloqueada usa o caminho convencional para evitar reutilizar uma intenção preparada sem esse filtro.

O executor impede refeição ao ar livre durante perigo observado e exige abrigo real; descansar em casa exige aproximação física de quatro metros e habitação segura. Estes checks não transferem comida nem reduzem necessidades por si.

## Escopo verificado e limites

Consultar [a Fase 09](../PHASE09.md) para os comandos executados, resultados finais e cobertura por ponto de entrada. A cobertura automática inclui os pontos acima, mas não todas as ações de objetos essenciais, saúde ou compromissos possíveis. Um contrato de falha ou uma rota disponível não prova que todas as ações da engine já a utilizam. Os níveis 4 e 5 definem elegibilidade; a integração de cada serviço deve ser demonstrada separadamente.

O modelo aceita subobjetivos imediatos, médios e longos. A geração atual concentra-se no imediato e no rendimento de médio prazo; não existe planeamento geral de estabilidade de longo prazo. Não foram removidos ledger, recibos, biografias, memórias sociais ou consequências pendentes para reduzir saves.

Os atalhos experimentais da guarda alimentar foram rejeitados para integração: equivalência de resultados não demonstrou benefício num workload representativo, e o par privado concluído aumentou CPU. A guarda operacional conserva o caminho convencional de contexto e revalidação. Os testes de invariantes também passaram sem esses atalhos; não se apresenta a experiência cancelada como otimização implementada.

Em `phase11`, uma compra adiada por falta de alimento ou abertura tem um responsável único pela nova tentativa no mesmo mercado. O ARP pode escolher rotas alternativas disponíveis. A chegada e a compra continuam transacionais, e só a refeição terminada resolve o objetivo alimentar. [Regras de espera e integração](HOUSEHOLD_FOOD11.md#nova-tentativa-de-compra-após-falha)
