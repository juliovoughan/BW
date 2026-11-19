# Alimentação preditiva e despensa na Fase 10

O workload `phase10` separa o planeamento da necessidade, a compra e o consumo. Um residente pode gastar dinheiro para comprar comida antes de sentir fome urgente, transportá-la no inventário e consumi-la mais tarde em casa ou onde a tenha consigo. A cidade usa o comércio, a mobilidade, o scheduler e o resolvedor de transações existentes.

## Ativação e continuidade

A opção explícita `workload: 'phase10'` ativa o comportamento alimentar dos NPCs. `Simulation.create({ workload: 'phase10' })` cria uma cidade com os sistemas urbanos e o ARP. `Simulation.fromSave(save, { workload: 'phase10' })` e a opção equivalente em `fromCheckpoint` atualizam uma cidade anterior. Carregar um save da Fase 09 sem indicar um novo workload conserva a sua regra anterior de refeições. A atualização preserva inventários, saldos e horários presentes no save. A despensa começa vazia e só aparece no inventário quando recebe um depósito. O save da Fase 10 conserva o workload e pode retomar sem repetir a opção. A conversão inversa para `phase09` é rejeitada.

```sh
npm ci
npm run headless -- --workload phase10 --population 100 --minutes 4320 --seed phase06-endurance-v1
npm run headless -- --load fase09.json --workload phase10 --minutes 1440
```

## Previsão

O Predictive Need System estima a fome no próximo momento plausível de compra. Usa um intervalo de até 24 horas, as taxas existentes de 0,07 por minuto acordado e 0,035 durante o sono previsto, e a nutrição própria que o cidadão espera poder alcançar. O risco situa-se nas bandas baixa, preparação, alta e crítica, com limites de preparação acima de 72, alta a partir de 80 e crítica a partir de 90. A meta usa a distância prevista acima de 72, antes de limitar o valor exibido a 100, e sugere até três porções. A fome canónica continua a aumentar ou diminuir pelas regras existentes. A projeção é matemática, sem sorteio ou simulação dos minutos futuros.

O horizonte pode passar pelo fecho do mercado ou pelo próximo compromisso de trabalho. O cálculo considera o sono habitual das 22h às 6h30, o turno no contrato atual e uma estimativa de percurso. A margem do planeador é de 20 minutos. Por exemplo, às 18h30, com fome 58 e sem comida, uma previsão até às 7h do dia seguinte chega à banda crítica e pode justificar comprar uma porção. A decisão usa os minutos lógicos da cidade. [Função de previsão](../packages/simulation/src/food/forecast.ts)

Cada avaliação deriva dos dados já disponíveis na decisão normal do cidadão. Acesso a casa, fome, alimentos detidos, fundos, relógio, atividade e turnos podem alterar o resultado na próxima decisão. As chegadas e mudanças já integradas nos eventos da população voltam a acordar os respetivos grupos. Os intervalos normais fornecem a revisão periódica. A previsão não tem fila própria nem é guardada no save. O save preserva os dados que permitem reconstruí-la e as atividades, viagens e tarefas já agendadas.

## Comprar e transportar

O residente reconhece o mercado público original da região da sua residência, identificado por `work-<região>-0001`. Outros mercados só entram na escolha quando estão na região atual e dentro da distância de observação da sociedade, normalmente 80 metros. O cálculo pode usar o horário anunciado de um mercado conhecido. O provisionamento verifica stock, preço e abertura efetiva quando chega ao balcão, a até quatro metros. Fora dessa distância, prepara uma viagem com o sistema de mobilidade existente. Uma chegada confirmada pode concluir a compra mesmo se o turno de trabalho começou entretanto. O cenário principal conserva o horário comercial de 7h a 21h. [Seleção e decisões de compra](../packages/simulation/src/food/provisioning.ts)

A procura imediata usa os limiares da rotina alimentar de cada cérebro. A compra antecipada pode ocorrer perto do fecho, com antecedência de 150 a 210 minutos conforme a diligência do cidadão, ou até 60 minutos antes de um turno. A reserva usa os alimentos que já possui e o risco futuro. A compra é limitada pela nutrição em falta, pelo alvo de até três unidades somando o inventário pessoal e a despensa atual, pela disponibilidade no balcão e por um quarto do saldo. Uma necessidade imediata, ou uma previsão crítica sem reserva, pode elevar o limite de despesa ao preço da primeira porção, se houver saldo suficiente. A transação é atómica, usa `economic.purchase` e pode comprar mais de uma unidade. O preço é pago por unidade e a loja perde a quantidade comprada. A compra deixa a comida no inventário pessoal e a fome é reduzida apenas se mais tarde houver consumo.

O depósito em casa pode conservar uma porção no inventário pessoal caso o turno esteja prestes a começar. Uma atividade em curso continua a reger o instante da próxima decisão. O provisionamento pode adiar o início de uma nova ação, como trabalhar, quando uma refeição urgente ou uma compra já iniciada ganha prioridade.

## Despensa e refeição

A despensa é um compartimento do inventário canónico identificado pelo par cidadão e habitação. `pantry.store` transfere comida existente do inventário pessoal para o compartimento. O resolvedor revalida a quantidade disponível, a capacidade de quatro unidades e a localização. O cidadão deve ser um residente adulto, vivo, estar a até quatro metros da residência atual, na mesma região, e não pode estar em trânsito nem ter uma ação de objeto em curso. A despensa só aceita alimentos com pelo menos 10 pontos de nutrição, e o compartimento vazio é removido. A partir do mesmo ponto de venda, só as propostas que respeitarem stock e saldo finitos são aplicadas. [Acesso e identidade](../packages/core/src/pantry.ts) · [Verificação no resolvedor](../packages/core/src/life-resolver.ts)

Cada residente possui o seu compartimento, mesmo quando partilha a habitação. Sair temporariamente leva apenas a comida carregada no inventário pessoal. Na mudança de residência, emigração ou morte, o stock fica contabilizado no compartimento original. O acesso depende da residência atual e das condições do cidadão, pelo que esse stock fica indisponível até o proprietário vivo ter novamente acesso àquela casa. Nesta fase a comida não é partilhada entre moradores nem transferida para um herdeiro.

Uma refeição usa primeiro alimento carregado, ou então alimento da despensa quando fisicamente acessível. Se a comida está em casa e o residente decide comê-la, a rotina pode levá-lo até lá. O consumo reduz stock e fome no fim da ação existente. Comprar e guardar não aplicam nutrição. O consumo de alimento já possuído funciona com a loja fechada. Em condições de tempestade, um residente abrigado pode usar a despensa em casa desde que a inundação esteja abaixo de 0,6 e o fogo abaixo de 0,25. Quando chega a hora de começar um descanso, a fome alta e uma porção acessível podem fazer o residente comer antes de dormir. O sono já iniciado segue a duração normal. [Seleção de comida de propriedade do cidadão](../packages/simulation/src/food/meals.ts) · [Integração na rotina](../packages/simulation/src/population/engine.ts)

## Preparação falhada e ARP

A previsão, por si só, não cria uma falha. Se houver uma necessidade previsível e um impedimento verificável à compra, o provisionamento pode encaminhar uma falha de nível 5 para o ARP. Por exemplo, uma reserva vazia e saldo zero perante uma janela aberta podem produzir `INSUFFICIENT_FUNDS` antes de a fome atingir 90. Uma loja fechada com uma abertura conhecida pode justificar simplesmente aguardar. Stock vazio só é consultado no local da compra. Uma rota proposta e recusada continua a usar a falha de viagem de nível 4. Um consumo sem stock é contado como falha doméstica. A próxima oportunidade de compra é avaliada pelas regras normais.

O provisionamento consulta o prazo de nova tentativa da falha alimentar correspondente. Fundos suficientes podem reabrir a oportunidade antes desse prazo. A rota do ARP pode usar comida própria acessível e as suas rotas conhecidas de rendimento e compra. O ARP conserva as restrições dos níveis 4 e 5. A observação e as decisões usam propriedades atuais do cidadão e dos locais que lhe são conhecidos, sem simular stock futuro ou consultar o preço de uma loja remota na previsão.

## Ensaios comparáveis e retoma

Usar diretórios novos e a mesma versão do código, seed e opções em ambos os percursos. A observação por hora e os checkpoints não alteram o estado simulado. Guardar um bloco inicial permite retomar em processos menores.

```sh
export NODE_OPTIONS='--max-old-space-size=5120'
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase10 --directory /tmp/bw10-control \
  --workload phase09 --population 3000 --days 30 \
  --seed phase06-endurance-v1 --max-blocks 1 --hard-timeout-ms 7200000
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase10 --directory /tmp/bw10-candidate \
  --workload phase10 --population 3000 --days 30 \
  --seed phase06-endurance-v1 --max-blocks 1 --hard-timeout-ms 7200000
```

Retomar uma execução que parou num checkpoint confirmado com o mesmo ambiente de execução e o mesmo código. O controlador por blocos pode encadear as retomas após paragens normais.

```sh
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase10 --directory /tmp/bw10-candidate \
  --resume true --max-blocks 3 --hard-timeout-ms 7200000
python3 -B tools/benchmark/phase09-complete.py \
  --directory /tmp/bw10-candidate --output /tmp/bw10-candidate-controller.json
python3 -B tools/report/phase10.py \
  --directory /tmp/bw10-control --directory /tmp/bw10-candidate \
  --output-directory /tmp/bw10-report
```

Os contadores de comida e os tempos do processo são observações transitórias. O relatório soma os incrementos das amostras confirmadas depois de cada retoma. O consumo canónico inclui outros canais, tais como ações de objetos. A percentagem de refeições de rotina com comida própria usa as refeições concluídas classificadas pelo observador, separadas em despensa, inventário e compra imediata. O custo da previsão está incluído no tempo total de provisionamento. Os volumes de despensa são medidas de stock, ao passo que os volumes guardados e consumidos são fluxos. A opção da Fase 10 usa o percurso normal de decisão da população. Os ensaios mantêm o CTS desligado.
