# Fase 10 — necessidades preditivas e abastecimento doméstico

## 1. Resumo executivo

A Fase 10 permite a um residente prever uma necessidade alimentar, comprar numa janela de comércio, transportar o alimento, guardá-lo no seu próprio compartimento doméstico e comê-lo mais tarde. O ensaio principal usa lojas das 7h às 21h. A quantidade consumida continua a ter origem num bem de stock finito e as vendas são pagas. Guardar comida transfere o bem e comer consome-o. A nutrição e as taxas de fome anteriores mantêm-se.

A referência operacional é `a1161e94b267242a3d9c437f4d8148edbb1cbec8`. `npm run check` confirmou **638 testes em 95 ficheiros**, TypeScript, validação de conteúdo e build. O baseline corrigido da Fase 09 (`17c82ad`) confirmou **616 testes em 90 ficheiros**. Os cenários de 10 e 100 habitantes por três dias, e de 300 e 1.000 por um dia, passaram. A execução principal usa 3.000 habitantes, alvo de 30 dias e a seed `phase06-endurance-v1`. [Código e assinatura](final-source.json) · [Validação](final-check.stdout.log) · [Baseline](baseline.json) · [Ensaios curtos](small-comparison/endurance.json)

O cenário controlado compra comida às 18h34 com fome moderada, paga 200 cêntimos, leva-a para casa e guarda-a. O mesmo residente come antes das 7h, depois de dormir e enquanto a loja está fechada. A variante de controlo mantém o estado inicial e fica sem essa refeição antecipada. Os testes também cobrem stock menor do que a quantidade pretendida, concorrência entre consumidores, fundos insuficientes, uma tempestade, mercados desconhecidos, mudança de residência e morte. [Regras e comandos](../../../docs/PREDICTIVE_FOOD10.md) · [Teste causal](../../../tests/phase10-integration.test.ts) · [Despensa](../../../tests/phase10-pantry.test.ts)

## 2. Predictive Need System

O residente estima a fome até à próxima oportunidade plausível de compra usando horários conhecidos, o turno, uma estimativa de deslocação e a comida a que espera ter acesso. A projeção usa até 24h, com quatro bandas de risco. É recalculada nas decisões existentes e nas reavaliações que a população já recebe por eventos. O save guarda os dados de entrada e as ações já decididas. [Desenho e critérios](design.md) · [Teste da previsão](../../../tests/phase10-forecast.test.ts)

Uma previsão pode adiar a compra ou o deslocamento para uma janela adequada. Os contadores `forecasts`, `forecastsCancelled` e `raisedPriority` observam cálculos, avaliações sem proposta e propostas de deslocamento/compra, respetivamente. Uma visita pode gerar mais de uma proposta. A contagem de compras tem vendas também motivadas por fome atual. A antecipação foi verificada diretamente no teste controlado. O ensaio agregado não mede a proporção de compras antecipadas nem o erro de previsão por indivíduo.

## 3. Reserva e origem da refeição

A meta de reserva tem até três porções somando a comida carregada e a despensa atual. A capacidade física do compartimento é quatro. A compra respeita stock, acesso e saldo. Alimento de outra pessoa ou guardado numa casa a que o residente já não tem acesso fica fora das suas opções. O save preserva o stock de cada compartimento e a identidade do proprietário. A despensa usa o inventário persistente, com chave por residente e habitação. [Modelo](../../../docs/PREDICTIVE_FOOD10.md) · [Concorrência, propriedade e conservação](../../../tests/phase10-pantry.test.ts)

A métrica principal é a proporção de refeições concluídas pela rotina que usaram alimento já comprado. O denominador soma refeições com comida carregada, da despensa e comprada no próprio ato. As refeições que fecharam uma recuperação ARP são um subconjunto. O consumo canónico também inclui outros canais e é reportado à parte. Volumes comprados, depositados e consumidos são fluxos distintos. Uma porção que já estava no inventário inicial pode entrar no fluxo de depósito.

## 4. Distribuição da fome e do consumo

A comparação curta usa 100 habitantes por três dias, no mesmo driver e no mesmo código, com a mesma seed, horários e recursos iniciais. Foram observados 72 intervalos horários em cada variante. O consumo canónico passou de **476 para 515** unidades. Das 21h às 7h, passou de **60 para 134**, e das 7h às 9h passou de **86 para 48**. Das 17h às 21h, passou de 154 para 152. Refeições próprias passaram de **303/476 (63,66%)** para **515/515 (100%)**, das quais 314 vieram da despensa. A fome média ponderada caiu de 54,65 para 53,72. A proporção ponderada de observações com fome ≥90 subiu de **4,36% para 4,53%**. Neste cenário a comida própria alterou os horários das refeições, com uma pequena subida no extremo da fome. [Comparação](small-comparison/comparison.json) · [Origem das refeições](small-comparison/household-food.json)

O A/B principal usa a execução **corrigida** de 3.000 habitantes da Fase 09. Foi verificada a igualdade do checkpoint inicial, alterando apenas o campo `workload` numa cópia temporária para comparar o hash. Inclui as diferenças de comportamento de todo o workload, entre elas a correção da precedência entre ARP e refeição. As observações por hora são da fome armazenada após os ticks e não medem quanto tempo uma pessoa esteve continuamente acima de um limiar. Os valores no checkpoint das 7h acompanham um instante específico da rotina. A intervenção das lojas até às 22h na Fase 09 tinha outro ponto de partida e serve como diagnóstico histórico do fecho. [Prova do estado inicial](matched-initial-state.json) · [Diagnóstico histórico](../../followups/food09/diagnosis.md)

## 5. Economia e acesso

A compra e o depósito foram validados separadamente e a despensa não altera o total de bens quando recebe uma transferência. Uma venda com stock ou fundos insuficientes respeita a disponibilidade. O caso controlado de caixa zero continua sem conseguir comprar. A execução observa produção, consumo, receitas, salários, preços e stock por mercado, além de transporte comercial. O total de importação inclui os bens transportados pelo serviço de comércio. [Testes de abastecimento](../../../tests/phase10-provisioning.test.ts) · [Dados de comércio](small-comparison/economy.json)

## 6. ARP e recuperação

O ARP tem permissão para ações dos níveis 4 e 5. Antecipar uma necessidade não cria um erro. Quando há um impedimento verificável à compra, a rotina pode encaminhar uma falha de nível 5 antes da fome crítica. A viagem continua a ser de nível 4. A avaliação pode também esperar por uma abertura já conhecida e a reexecução respeita a janela da falha. No A/B pequeno, o controlo terminou com 122 falhas canónicas e 19 repetições, enquanto a Fase 10 terminou com uma falha `SHOP_CLOSED` e zero repetições. Houve uma recuperação concluída na Fase 10, contra 51 no controlo. [Contadores do ARP](small-comparison/arp.json) · [Motivos de falha no provisionamento](small-comparison/predictive-needs.json)

## 7. Desempenho e persistência

No A/B curto, o CPU de avanço da simulação foi de 6,06s para 6,30s. A mediana de parede por hora lógica passou de 48,4ms para 55,6ms. O p95 passou de 231,5ms para 154,1ms. O RSS máximo do processo foi de 229,3 para 241,8MiB e o save passou de 1.195.547 para 1.217.870 bytes. O ensaio fornece uma trajetória curta de cada workload, com variação de alocação e de carga. Os tempos síncronos de provisionamento incluem o tempo de previsão. O perfil de motores, scheduler e resolvedor contém medidas sobrepostas. [Turnos e perfis](small-comparison/performance.json) · [Memória](small-comparison/memory.json) · [Checkpoints](small-comparison/persistence.json)

No dia 6 do A/B principal, a despensa da Fase 10 ocupava **1.507 bytes** em JSON compacto isolado, com 26 unidades. O componente canónico de recuperação passou de 6.566.371 para 7.854.054 bytes, com registos para 3.000 e 2.642 atores respetivamente. São tamanhos serializados do conteúdo lido no checkpoint, sem deduplicação. As medições de heap e RSS usam o processo de simulação. [Partições verificadas e método](checkpoint-components-day6.json)

O JSON carregável e o checkpoint segmentado preservaram, em teste, a despensa e o prazo de recuperação pendente. A continuação após carregar, a execução contínua e o avanço dividido produziram o mesmo hash futuro no cenário testado. O ensaio de 100 habitantes foi também restaurado no dia 1 e reproduziu os 1.001.670 bytes e o hash integral do dia 2, com RNG, scheduler e verificações de conservação. Os saves da Fase 09 podem manter as regras anteriores ou migrar explicitamente para `phase10`. A simulação legada de 100 habitantes manteve os mesmos bytes e hash ao fim do primeiro dia na referência corrigida e na fonte da Fase 10. Os ensaios desta fase operam com CTS desligado, sem BCCS ou journal ligados pelo runner. [Configuração](continuation.md) · [Teste de recuperação](../../../tests/audit10-runner.test.ts) · [Replay de 100 habitantes](final-100-replay.json)

## 8. Defeitos e alcance

A primeira execução longa revelou que o ARP podia recomeçar uma refeição no mesmo minuto em que a população deveria consumir a porção. A correção deixa a atividade concluir primeiro. O ensaio anterior ficou preservado até **6 dias e 11 horas confirmadas** e a repetição corrigida usa a mesma seed e o mesmo mundo inicial. O caso controlado tinha fome 96 e três pães. No minuto da primeira conclusão, a revisão corrigida consome um pão e regista fome 57,47. No checkpoint emparelhado do dia 6, passaram de **218 para zero** os residentes com comida, refeição, tarefas no mesmo minuto e a última atualização da população há oito horas ou mais. [Falha reproduzida](recovery-boundary-before.log) · [Trace corrigido](recovery-boundary-trace-after.json) · [Checkpoint anterior](pre-fix-meal-diagnosis.md) · [Checkpoint corrigido](post-fix-meal-diagnosis.md) · [Correções](bugs-fixed.md) · [Limites](bugs-open.md)

## 9. Recomendações para a Fase 11

Consultar as tarefas priorizadas de causalidade, continuidade, comportamento e medição. [Recomendações](recommendations-phase11.md)
