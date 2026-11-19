# Fase 10 — necessidades preditivas e abastecimento doméstico

## 1. Resumo executivo

A Fase 10 permite a um residente prever uma necessidade alimentar, comprar numa janela de comércio, transportar o alimento, guardá-lo no seu próprio compartimento doméstico e comê-lo mais tarde. O ensaio principal usa lojas das 7h às 21h. A quantidade consumida continua a ter origem num bem de stock finito e as vendas são pagas. Guardar comida transfere o bem e comer consome-o. A nutrição e as taxas de fome anteriores mantêm-se.

A referência operacional é `a1161e94b267242a3d9c437f4d8148edbb1cbec8`. `npm run check` confirmou **638 testes em 95 ficheiros**, TypeScript, validação de conteúdo e build. O baseline corrigido da Fase 09 (`17c82ad`) confirmou **616 testes em 90 ficheiros**. Os cenários de 10 e 100 habitantes por três dias, de 300 e 1.000 por um dia, de **3.000 por 30 dias** e de **10.000 por um dia** passaram. O ensaio principal usou a seed `phase06-endurance-v1`, completou 30 checkpoints diários e restaurou o último com os mesmos 259.751.547 bytes e hash. O ensaio preferencial de 60 dias ficou `NOT_RUN`. [Código e assinatura](final-source.json) · [Validação](final-check.stdout.log) · [Baseline](baseline.json) · [Ensaios curtos](small-comparison/endurance.json) · [Resistência](measurements/endurance.json) · [Restauro](final-readback.json)

Na trajetória mensal, a fome ≥90 passou de **8,89% para 4,60%** das observações horárias de residentes. Às 7h do último dia, passou de **627/2.979 para 25/3.000** residentes. O consumo pós-fecho cresceu e as tentativas falhadas registadas pelo ARP diminuíram. A Fase 10 iniciou **65,6% mais viagens**, atingiu um RSS de pico mais alto e produziu um save **13,5% maior**. O teste controlado estabelece que a compra antecipada permite uma refeição com a loja fechada. O A/B longo mede o conjunto de regras da Fase 10 numa seed. [Comparação](measurements/comparison.json) · [Economia e mobilidade](measurements/economy.json) · [Memória](measurements/memory.json)

O cenário controlado compra comida às 18h34 com fome moderada, paga 200 cêntimos, leva-a para casa e guarda-a. O mesmo residente come antes das 7h, depois de dormir e enquanto a loja está fechada. A variante de controlo mantém o estado inicial e fica sem essa refeição antecipada. Os testes também cobrem stock menor do que a quantidade pretendida, concorrência entre consumidores, fundos insuficientes, uma tempestade, mercados desconhecidos, mudança de residência e morte. [Regras e comandos](../../../docs/PREDICTIVE_FOOD10.md) · [Teste causal](../../../tests/phase10-integration.test.ts) · [Despensa](../../../tests/phase10-pantry.test.ts)

## 2. Predictive Need System

O residente estima a fome até à próxima oportunidade plausível de compra usando horários conhecidos, o turno, uma estimativa de deslocação e a comida a que espera ter acesso. A projeção usa até 24h, com quatro bandas de risco. É recalculada nas decisões existentes e nas reavaliações que a população já recebe por eventos. O save guarda os dados de entrada e as ações já decididas. [Desenho e critérios](design.md) · [Teste da previsão](../../../tests/phase10-forecast.test.ts)

Uma previsão pode adiar a compra ou o deslocamento para uma janela adequada. Os contadores `forecasts`, `forecastsCancelled` e `raisedPriority` observam cálculos, avaliações sem proposta e propostas de deslocamento/compra, respetivamente. Uma visita pode gerar mais de uma proposta. A contagem de compras tem vendas também motivadas por fome atual. A antecipação foi verificada diretamente no teste controlado. O ensaio agregado não mede a proporção de compras antecipadas nem o erro de previsão por indivíduo.

Nos 30 dias, foram observados **927.665** cálculos, **592.852** avaliações sem proposta e **306.599** propostas de deslocamento ou venda. A rotina contabilizou **159.962** transações de provisionamento, com **167.068** unidades compradas. A previsão usou **0,37 s** de parede síncrona dentro dos **27,71 s** do provisionamento. A seleção de porções próprias somou **1,13 s**. [Métricas por execução](measurements/predictive-needs.json)

## 3. Reserva e origem da refeição

A meta de reserva tem até três porções somando a comida carregada e a despensa atual. A capacidade física do compartimento é quatro. A compra respeita stock, acesso e saldo. Alimento de outra pessoa ou guardado numa casa a que o residente já não tem acesso fica fora das suas opções. O save preserva o stock de cada compartimento e a identidade do proprietário. A despensa usa o inventário persistente, com chave por residente e habitação. [Modelo](../../../docs/PREDICTIVE_FOOD10.md) · [Concorrência, propriedade e conservação](../../../tests/phase10-pantry.test.ts)

A métrica principal é a proporção de refeições concluídas pela rotina que usaram alimento já comprado. O denominador soma refeições com comida carregada, da despensa e comprada no próprio ato. As refeições que fecharam uma recuperação ARP são um subconjunto. O consumo canónico também inclui outros canais e é reportado à parte. Volumes comprados, depositados e consumidos são fluxos distintos. Uma porção que já estava no inventário inicial pode entrar no fluxo de depósito.

No mês, foram depositadas **46.934** unidades. As **177.155 refeições de rotina classificadas** usaram **100% alimento próprio**, com **46.772 da despensa (26,4%)** e **130.383 do inventário pessoal (73,6%)**. Nenhuma dessas refeições exigiu uma compra no instante do consumo. Em 9.202 delas, a conclusão também fechou um objetivo do ARP. O total contabilístico de consumo coincidiu com o total de refeições classificadas neste ensaio. O checkpoint final observou **162 unidades na despensa**, em 162 compartimentos. A instrumentação histórica longa da Fase 09 tem consumo contabilístico, sem a mesma classificação de origem. [Origens e reservas](measurements/household-food.json) · [Origens por hora](measurements/meal-sources.csv)

## 4. Distribuição da fome e do consumo

A comparação curta usa 100 habitantes por três dias, no mesmo driver e no mesmo código, com a mesma seed, horários e recursos iniciais. Foram observados 72 intervalos horários em cada variante. O consumo canónico passou de **476 para 515** unidades. Das 21h às 7h, passou de **60 para 134**, e das 7h às 9h passou de **86 para 48**. Das 17h às 21h, passou de 154 para 152. Refeições próprias passaram de **303/476 (63,66%)** para **515/515 (100%)**, das quais 314 vieram da despensa. A fome média ponderada caiu de 54,65 para 53,72. A proporção ponderada de observações com fome ≥90 subiu de **4,36% para 4,53%**. Neste cenário a comida própria alterou os horários das refeições, com uma pequena subida no extremo da fome. [Comparação](small-comparison/comparison.json) · [Origem das refeições](small-comparison/household-food.json)

O A/B principal usa a execução **corrigida** de 3.000 habitantes da Fase 09. Foi verificada a igualdade do checkpoint inicial, alterando apenas o campo `workload` numa cópia temporária para comparar o hash. Inclui as diferenças de comportamento de todo o workload, entre elas a correção da precedência entre ARP e refeição. As observações por hora são da fome armazenada após os ticks e não medem quanto tempo uma pessoa esteve continuamente acima de um limiar. Os valores no checkpoint das 7h acompanham um instante específico da rotina. A intervenção das lojas até às 22h na Fase 09 tinha outro ponto de partida e serve como diagnóstico histórico do fecho. [Prova do estado inicial](matched-initial-state.json) · [Diagnóstico histórico](../../followups/food09/diagnosis.md)

| Indicador nos 30 dias | Fase 09 corrigida | Fase 10 |
| --- | ---: | ---: |
| Observações horárias com fome ≥90 | 8,89% | 4,60% |
| Observações horárias com fome ≥70 | 32,63% | 23,39% |
| Fome média ponderada por residente | 62,28 | 58,30 |
| Fome ≥90, das 21h às 7h | 11,38% | 4,73% |
| Fome ≥90 às 7h no dia 30 | 627 / 2.979 | 25 / 3.000 |
| Percentil 95 de fome às 7h no dia 30 | 99,84 | 70,64 |
| Unidades consumidas das 7h às 9h | 50.082 | 16.372 |
| Unidades consumidas das 11h às 13h | 24.185 | 20.624 |
| Unidades consumidas das 17h às 21h | 29.112 | 34.006 |
| Unidades consumidas das 21h às 7h | 1.535 | 45.507 |

A proporção de fome ≥90 foi menor em **594** das 720 horas emparelhadas, igual em 70 e maior em 56. O intervalo final das 21h às 7h teve **0** unidades consumidas no controlo e **1.248** na Fase 10. O teste do residente com fome moderada demonstra que a dependência de adquirir comida na hora da refeição podia bloquear o consumo noturno. O ensaio mensal mostra que previsão, comida própria e conclusão efetiva de refeições reduzem esse problema em conjunto, com os horários e as regras físicas de nutrição de origem. A comparação curta teve sentido oposto no limiar ≥90 e houve horas com piora no mês. Confirmar o efeito da previsão isolada e a contribuição de acesso, trabalho, sono e clima exige experiências adicionais. [Série horária](measurements/hourly-hunger.csv) · [Checkpoints diários](measurements/daily-metrics.json) · [Gráfico](measurements/trajectory.svg)

## 5. Economia e acesso

A compra e o depósito foram validados separadamente e a despensa não altera o total de bens quando recebe uma transferência. Uma venda com stock ou fundos insuficientes respeita a disponibilidade. O caso controlado de caixa zero continua sem conseguir comprar. A execução observa produção, consumo, receitas, salários, preços e stock por mercado, além de transporte comercial. O total de importação inclui os bens transportados pelo serviço de comércio. [Testes de abastecimento](../../../tests/phase10-provisioning.test.ts) · [Dados de comércio](small-comparison/economy.json)

| Indicador acumulado ou no fecho indicado | Fase 09 corrigida | Fase 10 |
| --- | ---: | ---: |
| Residentes no dia 30 | 2.979 | 3.000 |
| Empregos no dia 30 | 1.828 | 1.830 |
| Produção alimentar, unidades | 167.230 | 173.634 |
| Consumo, unidades | 168.673 | 177.155 |
| Compras observadas, transações | 158.974 | 160.979 |
| Compras observadas, unidades | 158.974 | 168.085 |
| Compras observadas, cêntimos pagos | 34.463.057 | 35.315.513 |
| Pão nos cinco mercados no dia 30 | 8.151 | 6.037 |
| Preço do pão por mercado no dia 30, cêntimos | 96–139 | 114–141 |
| Unidades importadas, todos os bens do comércio externo | 36.165 | 26.017 |
| Estabelecimentos alimentares em operação no dia 30 | 5 | 5 |

Com oferta inicial igual, a oferta evoluiu de forma diferente ao longo da simulação. A Fase 10 produziu e consumiu mais, aumentou as unidades pagas por venda e terminou com menor stock de pão no retalho. As cinco lojas tinham stock no último checkpoint. Ao longo do mês, **26.476 falhas de provisionamento** foram por indisponibilidade de alimento, **1.383** por loja fechada e **355** por fundos insuficientes. A concentração das falhas por mercado e saldo requer estratificação antes de mexer na meta de reserva. [Séries económicas](measurements/economy.json) · [Falhas de provisionamento](measurements/predictive-needs.json)

## 6. ARP e recuperação

O ARP tem permissão para ações dos níveis 4 e 5. Antecipar uma necessidade não cria um erro. Quando há um impedimento verificável à compra, a rotina pode encaminhar uma falha de nível 5 antes da fome crítica. A viagem continua a ser de nível 4. A avaliação pode também esperar por uma abertura já conhecida e a reexecução respeita a janela da falha. No A/B pequeno, o controlo terminou com 122 falhas canónicas e 19 repetições, enquanto a Fase 10 terminou com uma falha `SHOP_CLOSED` e zero repetições. Houve uma recuperação concluída na Fase 10, contra 51 no controlo. [Contadores do ARP](small-comparison/arp.json) · [Motivos de falha no provisionamento](small-comparison/predictive-needs.json)

| Indicador do ARP, 30 dias | Fase 09 corrigida | Fase 10 |
| --- | ---: | ---: |
| Falhas canónicas de todas as ações elegíveis | 328.041 | 32.774 |
| Planos avaliados | 81.591 | 51.460 |
| Planos bloqueados | 31.480 | 42.462 |
| Falhas repetidas | 265.910 | 22.067 |
| Tentativas travadas pelo prazo de espera | 196.747 | 331.283 |
| Objetivos de recuperação concluídos | 59.192 | 9.918 |
| Tarefas `recovery.cohort` executadas | 99.049 | 42.937 |

O contador de rotina da Fase 09 registou 325.083 refeições falhadas. Na Fase 10, as recusas de compra passam pelo provisionamento, que registou **28.214** falhas encaminhadas ao ARP. São eventos em etapas diferentes. A Fase 10 registou zero roturas próprias na conclusão da refeição e o observador apanhou três interrupções de refeições. Os contadores runtime reiniciam com cada processo; a tabela usa totais canónicos ou deltas por janela da fila. [Evolução do ARP](measurements/arp.json) · [Perfil por tarefa](measurements/performance.json) · [Métricas alimentares](measurements/household-food.json)

## 7. Desempenho e persistência

No A/B curto, o CPU de avanço da simulação foi de 6,06s para 6,30s. A mediana de parede por hora lógica passou de 48,4ms para 55,6ms. O p95 passou de 231,5ms para 154,1ms. O RSS máximo do processo foi de 229,3 para 241,8MiB e o save passou de 1.195.547 para 1.217.870 bytes. O ensaio fornece uma trajetória curta de cada workload, com variação de alocação e de carga. Os tempos síncronos de provisionamento incluem o tempo de previsão. O perfil de motores, scheduler e resolvedor contém medidas sobrepostas. [Turnos e perfis](small-comparison/performance.json) · [Memória](small-comparison/memory.json) · [Checkpoints](small-comparison/persistence.json)

| Medida na execução de 30 dias | Fase 09 corrigida | Fase 10 |
| --- | ---: | ---: |
| CPU nos 720 avanços horários | 81,37 min | 75,07 min |
| p95 de parede por avanço | 24,29 s | 20,30 s |
| Tempo de parede da tarefa `population.cohort` | 46,31 min | 34,11 min |
| Tempo de parede da tarefa `mobility.person` | 17,31 min | 25,43 min |
| Tempo de parede da tarefa `recovery.cohort` | 4,23 min | 1,25 min |
| Tarefas executadas pelo scheduler | 1.167.128 | 1.378.415 |
| Viagens pessoais iniciadas | 186.473 | 308.729 |
| CPU dos checkpoints, somada por janela | 18,53 min | 13,32 min |
| Pico RSS observado em tentativas com fecho | 2,48 GiB | 3,55 GiB |
| Pico amostrado de heap em uso | 1.599,81 MiB | 2.049,93 MiB |
| Save final portátil | 228.785.971 B | 259.751.547 B |

Na Fase 10, o total dos quatro processos de simulação foi **96,04 min de CPU** e **90,87 min de parede**, incluindo instrumentação, validação e persistência. A população continuou a ser a tarefa mais cara. As viagens pessoais aumentaram 65,6%, com mais tempo em mobilidade e mais tarefas ao todo. A diminuição observada de CPU dos avanços tem a mesma definição nos dois ensaios. O novo comportamento e a época de execução são diferentes. O baseline histórico tem uma tentativa sem relatório de fecho, pelo que o seu pico RSS tem cobertura diferente. Os dados de GC, buffers, picos diários e filas estão nas séries brutas. [Desempenho](measurements/performance.json) · [Memória](measurements/memory.json) · [Persistência](measurements/persistence.json)

No dia 6 do A/B principal, a despensa da Fase 10 ocupava 1.507 bytes de JSON compacto, com 26 unidades. No dia 30 ocupava 9.212 bytes, com 162 unidades. Destas, 117 estavam acessíveis naquele instante, 36 estavam na residência atual sem acesso naquele instante e 9 ficaram numa residência anterior. No dia 30 o componente canónico de recuperação passou de 6.646.849 para 9.192.368 bytes entre os workloads, com registos para 3.005 e 2.818 atores. São tamanhos serializados de componentes, sem deduplicação. A previsão é transitória. As medições de heap e RSS usam o processo de simulação. [Partições do dia 6](checkpoint-components-day6.json) · [Partições do dia 30](checkpoint-components-day30.json)

O stress de 10.000 habitantes completou um dia, com **11,48 min de parede no worker**, **1,59 GiB de pico RSS**, p95 de avanço de **153,94 s** e save de **86.673.287 bytes**. O readback reproduziu os bytes e o hash integral. Este cenário mede escala inicial, quando a comida inicial ainda cobre parte do dia. A Fase 10 registou 13.712 consumos e zero compras de provisionamento nesse dia. O ensaio de 60 dias não foi iniciado. [Stress e perfil](measurements/endurance.json) · [Restauro de 10.000 habitantes](final-10000-readback.json)

O JSON carregável e o checkpoint segmentado preservaram, em teste, a despensa e o prazo de recuperação pendente. A continuação após carregar, a execução contínua e o avanço dividido produziram o mesmo hash futuro no cenário testado. O ensaio de 100 habitantes foi também restaurado no dia 1 e reproduziu os 1.001.670 bytes e o hash integral do dia 2, com RNG, scheduler e verificações de conservação. Os saves da Fase 09 podem manter as regras anteriores ou migrar explicitamente para `phase10`. A simulação legada de 100 habitantes manteve os mesmos bytes e hash ao fim do primeiro dia na referência corrigida e na fonte da Fase 10. Os ensaios desta fase operam com CTS desligado, sem BCCS ou journal ligados pelo runner. [Configuração](continuation.md) · [Teste de recuperação](../../../tests/audit10-runner.test.ts) · [Replay de 100 habitantes](final-100-replay.json)

Na execução principal, os processos retomaram dos dias 7, 17 e 27 e confirmaram até ao dia 30. O restauro independente do último checkpoint leu a imagem em **18,04 s** e confirmou o hash `f1bdd2260b2a9d55543a666cae2103802097ae7fd029aa2ccfb0d4d716469a3a`, a integridade e a conservação dos totais iniciais. Os registos brutos guardam as configurações e as tentativas admitidas. O ZIP de registos exclui os objetos volumosos do armazenamento de checkpoints. [Controlador](final-3000-completion.log) · [Restauro final](final-readback.json) · [Registos brutos](raw-endurance.zip)

## 8. Defeitos e alcance

A primeira execução longa revelou que o ARP podia recomeçar uma refeição no mesmo minuto em que a população deveria consumir a porção. A correção deixa a atividade concluir primeiro. O ensaio anterior ficou preservado até **6 dias e 11 horas confirmadas** e a repetição corrigida usa a mesma seed e o mesmo mundo inicial. O caso controlado tinha fome 96 e três pães. No minuto da primeira conclusão, a revisão corrigida consome um pão e regista fome 57,47. No checkpoint emparelhado do dia 6, passaram de **218 para zero** os residentes com comida, refeição, tarefas no mesmo minuto e a última atualização da população há oito horas ou mais. [Falha reproduzida](recovery-boundary-before.log) · [Trace corrigido](recovery-boundary-trace-after.json) · [Checkpoint anterior](pre-fix-meal-diagnosis.md) · [Checkpoint corrigido](post-fix-meal-diagnosis.md) · [Correções](bugs-fixed.md) · [Limites](bugs-open.md)

## 9. Recomendações para a Fase 11

Consultar as tarefas priorizadas de causalidade, continuidade, comportamento e medição. [Recomendações](recommendations-phase11.md)
