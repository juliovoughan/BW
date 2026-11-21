# Fase 11 — orçamento, validade e deslocações

O workload `phase11` prolonga a alimentação preditiva introduzida na Fase 10. A mesma configuração urbana mantém as lojas das 7h às 21h, a nutrição e a evolução da fome. A despensa de cada morador continua a ter capacidade para quatro unidades em casa. O planeador admite até seis unidades no total, incluindo duas porções de transporte na meta de abastecimento. O inventário e a presença física continuam a determinar o acesso.

```sh
npm ci
npm run headless -- --workload phase11 --population 100 --minutes 4320 --seed phase06-endurance-v1
npm run headless -- --load fase10.json --workload phase11 --minutes 1440
```

## Orçamento doméstico

O `HouseholdBudgetPlanner` calcula o dinheiro disponível e o custo esperado de alimentação a partir de caixa, obrigações, saldo de comida e uma cotação conhecida. Reserva renda, atrasados, despesas recorrentes e tarifas futuras quando existe um percurso essencial cotado. Uma renda associada a uma despesa já registada entra uma vez no cálculo. Uma tarifa já paga também entra uma vez. O salário esperado limita a janela de risco e continua condicionado ao trabalho e à liquidação. A avaliação de compra limita o horizonte a sete dias lógicos e pode marcar um défice previsível.

A reserva é uma restrição de decisão do residente. O dinheiro permanece na conta original até uma venda, tarifa ou obrigação real ser paga. A avaliação no balcão lê as obrigações e os fundos atuais. Uma versão compacta do último plano guarda a data, orçamento, reserva, défice, rendimento previsto e feedback da última compra. Reavaliações entram pela decisão existente da população, principalmente por necessidade, chegada ou oportunidade. Os índices por residente são derivados e reconstituídos no carregamento. [Código do orçamento](../packages/simulation/src/food/budget.ts)

## Estratégia de abastecimento

O `Food Provisioning Strategy` avalia cotação, disponibilidade, nutrição, tempo de repetir o percurso, fundos, validade e espaço. Também usa diligência e desperdício recente como modificadores limitados. Há quatro candidatos de cobertura por compra. `DAILY` privilegia a próxima janela, `SHORT` aceita uma reserva de alguns dias e os candidatos `WEEKLY` e `EXTENDED` exigem cobertura que possa ser adquirida e usada dentro da validade. A capacidade real da cidade limita os dois últimos. O comércio público de refeições prontas e as estratégias `PREPARED_MEALS` e `HYBRID` ficaram pendentes.

A cotação atual só é usada no mercado ao alcance físico do residente. O PNS pode sugerir uma visita usando o horário anunciado e a necessidade prevista. A venda é revalidada pelo resolvedor no balcão, com o stock e dinheiro reais. O plano limita a quantidade pela reserva já detida e pela vida útil conhecida. Se o preço cotado for pelo menos 25% superior à referência do produto, a compra cobre apenas o défice até à próxima oportunidade, com possibilidade de uma porção urgente quando houver fundos e stock. Isso reduz compras extra em picos de preço. Esperar uma janela melhor pode ser uma decisão normal. A falha observada num abastecimento vital pode ativar o ARP de nível 5 e a falha de deslocação pode ativar o nível 4. Também na recuperação, o abastecimento respeita os fundos depois de obrigações. [Estratégia e limites físicos](../packages/simulation/src/food/strategy.ts) · [Integração com o balcão](../packages/simulation/src/food/household-provision.ts)

## Validade e desperdício

Alimentos da cidade mantêm lotes compactos de quantidade, prazo, valor contabilístico e, quando registada, a estratégia da aquisição. O prazo parte da hora lógica de criação, agrupada em lotes de 60 minutos. O pão tem três dias e as bolachas catorze. Em migração explícita, o lote antigo sem data recebe a hora lógica do save como referência. O stock exterior abstrato tem quantidades finitas e começa a envelhecer ao sair dessa reserva. A regra determinística deixa cada unidade antiga no mesmo inventário.

Comprar, depositar, transferir e transportar preservam a validade. O consumo escolhe a unidade que expira primeiro entre as unidades acessíveis de casa e do inventário pessoal. Uma porção que expira antes do minuto de conclusão fica fora do consumo e é contabilizada como desperdício. Os bens em trânsito e as porções reservadas num objeto conservam a validade e são liquidados ao fim da ação física. Os relatórios distinguem quantidade, valor, idade e a estratégia quando o lote tem essa origem. O valor perdido continua contabilizado como custo e a transação de descarte não gera pagamento. Um único agendamento central acorda na próxima validade e agrupa os inventários devidos. [Lotes e migração](../packages/core/src/food-shelf-life.ts) · [Agendamento](../packages/simulation/src/food/expiry.ts)

## Consolidação de deslocações

Uma decisão de abastecimento pode aproveitar uma deslocação de trabalho ou de retorno à residência que o residente já está a decidir. A paragem exige comércio conhecido, chegada dentro do horário, pequena diferença face ao percurso direto e fundos para as duas pernas. O código aceita no máximo 220 metros e cinco minutos adicionais, incluindo um minuto de compra. A fome ≥90 pode justificar viagem exclusiva, sem depender de encaixar num outro compromisso.

A deslocação para a loja conserva na sua ficha a continuação para casa ou trabalho. A venda exige presença real no balcão. Depois dela, o próximo minuto confirma o segundo trajeto pelas rotas normais. Uma mudança de emprego, prazo vencido, tempestade ou percurso indisponível pode interromper a continuação. Uma paragem pode ter duas pernas e ambas contam como viagens no contador canónico. [Regras físicas e de tempo](../packages/core/src/mobility/routes.ts) · [Teste de percurso e restauro](../tests/phase11-integration.test.ts)

## Compatibilidade

Carregar um save da Fase 10 mantém as regras que esse save declara. Usar `workload: 'phase11'` em `Simulation.fromSave` ou `fromCheckpoint` ativa a migração numa cópia. O mesmo arquivo passa a incluir prazos de alimento, medidas de desperdício, estratégias e paragens em curso. O checkpoint segue a serialização normal do scheduler e dos sistemas físicos. [Ensaios e retoma](../artifacts/phases/phase-11/continuation.md)

## Complemento obrigatório de lotes

A previsão e a venda usam a validade individual dos lotes. O PNS estima quantas porções estarão acessíveis e válidas quando puderem ser consumidas. A cotação de abastecimento no balcão examina a sequência FEFO em quantidades limitadas. As cotações de frete excluem stock vencido. O resolvedor conserva o prazo ao transferir ou dividir a quantidade. A retirada de uma despensa própria usa a mesma verificação de acesso do depósito. Os saves existentes conservam as suas datas.

Uma refeição já escolhida pela Utility AI com alimento utilizável onde o cidadão está precede uma nova viagem preventiva. Uma porção que expira antes do fim dos 20 minutos da ação não faz essa guarda. O minuto de serviço de uma paragem já confirmada continua disponível. O deferimento termina com o ciclo normal de ação, quando o cidadão pode avaliar comprar novamente. [Auditoria, testes e revalidação](../artifacts/followups/phase-11-food-lots/phase-summary.md)

## Nova tentativa de compra após falha

Uma falha observada de stock utilizável ou de abertura pode deixar uma compra pendente em `Citizen.foodPurchaseRetry`. Há uma ficha por cidadão, com mercado, motivo, momento da falha, próximo instante elegível e prioridade. A compra suspensa fica fora da seleção e o cidadão pode executar outras rotinas. Uma atividade em curso mantém o seu fim. Se o cidadão estiver ocioso, o prazo pode terminar essa espera; a compra disputa a decisão contra atividades elegíveis no próximo instante de escolha.

Na falta de stock, o prazo inicial é de 30 minutos na configuração padrão. Novas falhas no mesmo mercado aumentam a espera até seis horas. Se o balcão estiver fora do horário, a próxima abertura anunciada pode definir a próxima avaliação. Alimento utilizável observado no mercado aberto pode antecipar a tentativa no próximo momento de decisão. A observação exige a presença no raio local já definido pelo modelo social. A compra ainda exige chegada ao balcão, fundos, horário e stock válido no momento de transferir. Uma reposição distante por si só não altera a intenção.

Uma compra confirmada ou uma refeição que satisfaça a necessidade pode retirar a intenção pendente. A rotina populacional arbitra a nova tentativa no mesmo mercado, enquanto o ARP pode procurar alimento já possuído, rendimento ou um fornecedor alternativo conhecido. Um objetivo pessoal de abastecimento espera se a rotina já trata o mesmo mercado. As falhas continuam no histórico. Saves antigos carregam sem a ficha. Uma falha alimentar ainda ativa do ARP pode fornecer o prazo de partida. [Elegibilidade e observação](../packages/simulation/src/food/retry.ts) · [Testes agendados e restauro](../tests/phase11-food-retry.test.ts)
