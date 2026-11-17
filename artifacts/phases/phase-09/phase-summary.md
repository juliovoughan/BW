# Fase 09 — resumo de implementação e evidências

**A revisão final concluiu 3.000 habitantes por 30 dias e 10.000 por um dia. A suíte de fecho passou 615 testes em 89 ficheiros.** O ARP reduziu a repetição de refeições impossíveis nos casos acompanhados. A fome grave atingiu mais residentes no final da trajetória com recuperação do que no mesmo marco da Fase 08. [Comparação de 30 dias](paired-30d-observations.md) · [Prova em dois cidadãos do save histórico](historical-comparison.md).

## Baseline confirmado

Referência `ef6cc74`: **517 testes aprovados em 73 ficheiros**, typecheck, validação de conteúdo e build aprovados. O comando executou de 11 de novembro de 2026, 18:16:42 a 18:22:23 UTC. Evidência: [baseline.json](baseline.json), [manifesto do comando](baseline/reference-checks.command.json) e logs preservados. Isso não é um resultado da suíte final modificada.

## Revisões e resultados que não devem ser misturados

| Série | Fonte / estado | Evidência confirmada |
| --- | --- | --- |
| Baseline histórico desta fase | `ef6cc74`, regras anteriores ao ARP | 517/517 testes, 73 ficheiros; tipos, conteúdo e build aprovados |
| Revisão operacional v1 | `da2b19c`, fingerprint `987fc8aba10ce96e98c08cc02b3205bef6b1c112e1edf9221f33d9e03f16dfa4` | 586/586 testes em 81 ficheiros, tipos, conteúdo e build; mais três testes de journal e validação dos adaptadores executados separadamente |
| Revisão intermédia v2 | `8d6742e1287bcc26cc8d8d34be49ac891097f505`, fingerprint `35ffb74d90732afeeefc0934dfa2670c01c8984b80fd9eca66ebc5c3095a3e88`, 184 ficheiros | 605/605 testes em 87 ficheiros, tipos, conteúdo e build; depois foi reproduzida a divergência de load interrompido |
| Revisão operacional final | `49f494c7653925e73d76541c1f987fc732b5c115`, fingerprint `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd`, 184 ficheiros | **610/610 testes em 88 ficheiros**, typecheck, conteúdo e build; preserva a tarefa já devida durante o restauro |

Os ficheiros [vitest-frozen.json](checks/vitest-frozen.json), [frozen-regression.command.json](checks/frozen-regression.command.json), [vitest-journal.json](checks/vitest-journal.json), [final-adapters-journal.command.json](checks/final-adapters-journal.command.json) e [vitest-v2-corrective.json](checks/vitest-v2-corrective.json) mantêm o âmbito das execuções anteriores. Os 47 testes corretivos, os dois testes negativos de interrupção e os 15 selecionados após a última correção são provas separadas; não se somam novamente à suíte. A prova desta revisão está no [comando](checks/final-revision-checks.command.json) e [Vitest](checks/vitest-final-revision.json). A mudança de executor e as datas reais são preservadas; CPU/parede de épocas distintas não entram numa mediana comum.

## Escopo operacional

| Área | Estado | Escopo real |
| --- | --- | --- |
| Contratos e modelo ARP | IMPLEMENTADO | Falha técnica/percebida, níveis obrigatórios, memória compacta e componente v1 |
| Filtro de categorias | IMPLEMENTADO / TESTADO por testes dedicados | Apenas níveis 4/5; níveis 1–3 excluídos mesmo com urgência crítica |
| Pesquisa causal | IMPLEMENTADO | Limites, ciclos, requisitos, backoff por alvo, objetivo raiz persistente, conhecimento próprio e rotas curtas |
| Alimentação após falha | IMPLEMENTADO | Ligação à refeição real concluída; guarda contra repetição impossível |
| Viagem e rendimento após falha | IMPLEMENTADO / TESTADO em integração | Viagem real recusada no nível 4 e salário realmente em atraso, sem inferir a caixa empresarial |
| Rotas físicas | IMPLEMENTADO | Comida própria, compra conhecida, deslocação, candidatura, espera por pagamento e descanso existentes |
| Cobertura de todas as ações elegíveis | PARCIAL | Conferir hooks reais; existência do contrato não certifica cada serviço |
| Horizonte longo | PREPARADO | Valor no schema; sem política geral geradora de planos longos |
| Saves | IMPLEMENTADO | Componente opcional versionado; upgrade explícito e puro, saves antigos inativos por padrão |
| Observabilidade e runner | IMPLEMENTADO | Métricas compactas, inspector técnico somente leitura, retoma pelo runner existente |
| Otimização de propriedades | REJEITADO para integração | Ganhos em 3.000 não foram universais; runtime conserva validação de referência |
| Otimização de persistência | REJEITADO para integração | Não demonstrou benefício repetível do save completo; runtime conserva streams de referência |
| Atalhos experimentais da guarda alimentar | REJEITADO para integração | Equivalência verificada nos casos executados, sem benefício demonstrado num workload representativo; caminho convencional conservado |
| Auxílio, crédito, roubo | NÃO IMPLEMENTADO | Nenhum serviço fictício foi acrescentado para alimentar o ARP |
| Novas mecânicas/visuais | NÃO INICIADO | Fora do escopo pedido |

## Cenários comportamentais executados

[scenarios-10-100-300.json](scenarios-10-100-300.json) contém **18 execuções anteriores às correções v2, PASSED nas invariantes verificadas**, durante um dia lógico: populações 10/100/300, cenários caixa zero/sem vaga/comida própria e modos convencional/recuperação. Cada combinação teve uma execução, não cinco repetições independentes.

| Caso focal / população | Falhas de refeição convencional → ARP | Refeições consumidas convencional → ARP | Estado económico final |
| --- | ---: | ---: | --- |
| Caixa zero / 10 | 71 → 1 | 0 → 0 | Caixa 0, fome 100; contratação posterior existente não garantiu rendimento |
| Caixa zero / 100 | 71 → 1 | 0 → 0 | Caixa 0, fome 100 |
| Caixa zero / 300 | 71 → 1 | 0 → 0 | Caixa 0, fome 100 |
| Sem vaga / 10 | 71 → 1 | 0 → 0 | Sem emprego, caixa 0, fome 100 |
| Sem vaga / 100 | 71 → 1 | 0 → 0 | Sem emprego, caixa 0, fome 100 |
| Sem vaga / 300 | 71 → 1 | 0 → 0 | Sem emprego, caixa 0, fome 100 |
| Comida própria / 10 | 0 → 0 | 3 → 3 | Consumiu os bens finitos realmente possuídos |
| Comida própria / 100 | 2 → 1 | 3 → 3 | Nenhuma comida ou dinheiro criado |
| Comida própria / 300 | 2 → 1 | 3 → 3 | Nenhuma comida ou dinheiro criado |

A redução de tentativas não é recuperação automática da pobreza. Os cenários sem meios continuam em necessidade, conforme as regras reais. Um teste de integração separado valida o percurso positivo com vaga local genuína e financiada, contrato após aproximação física, trabalho remunerado e consumo efetivo de alimento. Isso demonstra uma rota possível, não garante que exista na cidade inteira.

A alteração de elegibilidade da refeição bloqueada permite trabalho e descanso válidos mantendo os scores, necessidades e regras anteriores. Os hashes dos modos comportamentais podem divergir legitimamente. Os tempos das 18 execuções têm amostragem limitada e não provam uma redução geral de CPU/RAM.

## Execuções v1 preservadas

| Ensaio | Estado registado | Progresso efetivo |
| --- | --- | --- |
| 1.000 cidadãos / um dia | PASSED | Um dia completo, seed `phase06-endurance-v1`, workload `phase09` |
| 3.000 cidadãos / alvo 30 dias | EXTERNALLY_INTERRUPTED | **4 dias completos e mais 5 horas**; não concluído nem aprovado como 30 dias |
| A/B de 100 cidadãos / um dia | PASSED | Cinco repetições por modo e uma repetição de aquecimento por modo; [relatório](arp-ab-100.json) |
| CTS/BCCS curto, 100 cidadãos / 240 minutos | PASSED | Original, Turn, World e ambas; cinco repetições medidas por modo e um aquecimento por modo; [relatório](bccs-short.json) |

O ensaio principal v1, em `/workspace/blackwater09-runs/main-3000-30d`, recebeu `SIGINT` intencionalmente para permitir as correções. O worker registou `EXTERNALLY_INTERRUPTED` e guardou a fronteira segura no instante lógico **6480**, com **54.878.587 bytes** portáteis e hash `0af9f334b5ba9bbc8f1196437c741e8d382e1291bf0de4739043cd946a600045`. O checkpoint selecionado é `3bacefe2037b30c4b879edf60ff2f788bf63457b70708be21a399933f214cf69`. O [registo da intervenção](v1-controller-cancellation.json) conserva a fronteira conhecida quando o sinal foi enviado; a fronteira posterior acima vem do manifesto confirmado após o encerramento seguro. Não foi timeout, prova de OOM ou falha de integridade.

A fonte da v1 foi preservada em `/workspace/blackwater-phase09-v1`. A retoma de referência exige esse checkout e a configuração original. A série intermédia e a final usam diretórios próprios; não reinterpretam o mesmo manifesto com outra versão de regras.

O A/B de um dia não registou falhas de rotina nem diferença nas 150 unidades alimentares consumidas por modo. Portanto, mede sobretudo o custo inicial de ativar o componente; não demonstra redução de CPU de uma recuperação ativa. As medianas de CPU total do processo foram 3.847,602 ms sem ARP e 4.011,032 ms com ARP. Não se elimina a dispersão nem se declara aceleração. O benchmark CTS/BCCS conservou os hashes completos entre modos, mas as medianas de CPU aumentaram de 1.071,413 ms no original para 1.413,173 ms com ambas as caches. O CTS continua desligado por padrão.

Um teste separado com recuperação realmente pendente, dez NPCs e 360 minutos por modo verificou preparação sem consumir RNG/tempo, persistência de segmentos em backing de memória, reabertura e limpeza. Foi reexecutado no conjunto corretivo v2. É uma prova de correção pequena, não uma medição de durabilidade entre processos do sistema operativo ou de ganho geral de RAM.

### Telemetria v1 e correção de atribuição

Na v1, metadados de contas/inventários acrescentavam o ID do estabelecimento a `actorIds`. O observer da Fase 08 exigia exatamente um ator para atribuir consumo e podia classificar uma refeição paga como falhada/ambígua. Os contadores canónicos de consumo e a contabilidade continuaram corretos. A reprodução confirmou FIFO e rejeitou a hipótese inicial de inversão de eventos. O observador focal usado nos cenários acima já contava o sucesso corretamente e permaneceu inalterado.

Nos dados urbanos v1, usar consumo canónico e não inferir uma taxa global de falhas a partir das heurísticas de atribuição afetadas. A correção v2 filtra os IDs derivados para jogador/cidadãos; o teste passou com consumo canónico/atribuído 1 e falhas/ambiguidades 0. Ver [ARP09-016 e a prova](bugs.md). Nenhum dado bruto v1 ou relatório histórico da Fase 08 foi reescrito.

## Otimizações medidas e rejeitadas

O ensaio isolado de rendas tem cinco processos independentes por população/modo e hashes completos iguais. O seu resultado é **de subsistema**; o [relatório](performance-property-rent-comparison.json) conserva resultados favoráveis e desfavoráveis, dispersão e ressalvas de concorrência.

A comparação de dias completos da `phase06`, ARP ausente, executou 20 workers em checkouts congelados. A CPU mediana da candidata aumentou **1,82% em 100 NPCs** (cinco pares) e **4,54% em 1.000** (três pares). Dois pares independentes de 3.000 mostraram reduções de 12,03% e 3,76%, com ressalvas de concorrência e amostra pequena; o RSS teve direções diferentes. Todos conservaram hashes/bytes e readback. A alteração não foi integrada. Ver [performance-property-summary.md](performance-property-summary.md).

As experiências de persistência conservaram bytes/manifestos mas tiveram resultados mistos ou desfavoráveis do save completo. Foram rejeitadas, os streams de referência foram repostos e os patches preservados em [persistence-decision.json](persistence-decision.json). Não se apagaram históricos ou recibos para produzir saves menores. Não se declara aceleração geral, redução geral de RSS ou compressão de estado canónico.

A primeira candidata de guarda alimentar conservou hashes completos em três pares de continuação do checkpoint v1 do dia quatro durante 60 minutos: [guard-comparison.json](guard-comparison.json). No checkpoint de origem não havia ator ativo sem memória alimentar, que era a condição desse atalho. A observação é estática e as medições têm dispersão; o resultado é **INCONCLUSIVO / NÃO INTEGRADO**, sem ganho atribuível demonstrado.

A segunda candidata usava pré-condições privadas para evitar reconstruir contexto: [decisão](guard-PRIVATE-decision.json) e [elegibilidade do ponto de partida](guard-PRIVATE-eligibility.json). Entre 2.340 atores ativos, nenhum tinha a condição financeira de caixa zero que o atalho pretendia acelerar; oito possuíam comida. Estes são contadores estáticos do checkpoint, não medições de chamadas poupadas no intervalo. O único par medido concluído conservou os hashes integrais e os **52.002.803 bytes** finais, mas a CPU de avanço aumentou de **17.057,973 para 21.949,102 ms (+28,67%)**. Não se calculou uma mediana de três pares: os outros pares planeados não foram concluídos.

A experiência privada foi cancelada intencionalmente e ficou **INCOMPLETE**, sem ser classificada como falha da engine. A candidata foi **REJEITADA para integração** e os resultados desfavoráveis ficaram preservados. Os cinco testes de invariantes da guarda passaram também no runtime sem a otimização. A revisão final inclui as quatro correções verificadas, sem estes atalhos. As medições de 12, 13 e 16 de novembro pertencem a épocas identificadas do executor e não são agregadas numa mediana de benchmark comum.

## Validação final e resistência

A verificação da revisão operacional executou em **13 de novembro de 2026, 14:00:57–14:08:48 UTC**. Passaram **610/610 testes em 88 ficheiros**, typecheck, validação de conteúdo e build. Os avisos existentes do bundle/dependências permanecem identificados no log. Os 517/73 pertencem ao baseline, 586/81 à v1 e 605/87 à revisão intermédia.

A última correção preserva tarefas de recuperação já presentes ao instalar handlers durante o load. Um snapshot WEGO interrompido às 541 continha tarefa devida às 541; o installer antigo deslocava-a para 542 e mudava a sequência 152 para 155. Dois testes falharam antes, incluindo a divergência do futuro aos 661. Depois da correção, passaram os 15 selecionados de restauro/journal/cache/integração e a suíte completa. O clamp de novos wakes continua positivo. Ver [diagnóstico](checks/interruption-load-diagnosis.json), [prova positiva](checks/vitest-interrupted-restore-fixed.json) e [ARP09-017](bugs.md).

No fecho de 16 de novembro, a suíte já incluía os cinco testes do controlador sequencial. Passaram **615/615 testes em 89 ficheiros**, typecheck, validação de conteúdo e build. [Resultado por teste](checks/vitest-close.json) · [Comandos, horários e códigos de saída](checks/post-final-queue.json).

| Ensaio final | Resultado | Estado portátil confirmado |
| --- | --- | --- |
| 1.000 cidadãos / um dia | PASSED | 8.408.275 bytes, SHA-256 `21888944e298462844cb9f5970ea7157f6c3760dccfa411ffff3b173de018c67` |
| 3.000 cidadãos / 7 dias | Marco confirmado no ensaio principal | 79.988.781 bytes, SHA-256 `ec52c27cc0cc11df6b04814a0e5cfbeec27a9407406f0967679f3ac00032f5ed` |
| 3.000 cidadãos / 30 dias | PASSED | 234.013.691 bytes, SHA-256 `537c7799e498445a8f90686bc95d202a985ca06ac29cac9108c30aecc245333f` |
| 10.000 cidadãos / um dia | PASSED | 86.307.015 bytes, SHA-256 `b6869fea759bfb6ccec8e4e8486c192a8646ba2db2ac5f9699e8d5f10845301a` |
| 3.000 cidadãos / 60 dias com ARP | NOT_RUN | Ensaio opcional |

O principal usou a seed `phase06-endurance-v1`, workload `phase09` e ARP ativo. O scheduler convencional avançou em blocos de 60 minutos, com checkpoints diários e segmentos de 524.288 bytes. CTS, BCCS e journal ficaram desligados nesta trajetória. Node 24.19, quota de duas CPUs, cgroup de 8 GiB e heap de 5.120 MiB. O pico RSS entre os cinco processos foi de **3.367.682.048 bytes**. [Resultados dos três ensaios](final-outcomes.md) · [Medições por processo](run-data-final/performance.json) · [Memória](run-data-final/memory.json).

O replay independente do dia 7 ao 8 reproduziu o hash e os 87.828.761 bytes completos, incluindo RNG e scheduler. A leitura integral do checkpoint do dia 30 confirmou os 234.013.691 bytes, a integridade do mundo e a conservação face aos totais iniciais. [Replay 7→8](final-replay-07-08.json) · [Leitura do dia 30](final-readback-30.json).

Às 07:00 do dia 30 havia **2.999 residentes, 1.814 empregados, fome média 89,79 e 2.041 residentes com fome ≥90**. A cidade produziu 164.622 e consumiu 162.723 unidades alimentares ao longo dos 30 dias. A fila terminou com 3.138 tarefas. No marco correspondente da Fase 08, 530 de 3.000 residentes tinham fome ≥90. A proporção com ARP foi maior em 21 das 30 fronteiras diárias e em 570 das 720 amostras horárias comparáveis. Ao longo das 720 horas, a proporção das observações de residentes com fome ≥90 passou de 6,94% para 13,78%. Esta comparação entre trajetórias orienta a investigação do acesso, rendimento e decisões alimentares. A atribuição de causa exige experiências controladas. [Série diária e horária](run-data-final/report-data.md) · [Comparação diária](paired-30d-observations.md).

A experiência com o checkpoint real do dia 60 da Fase 08 verificou o mesmo mundo de partida e avançou um dia com a recuperação desligada e ligada. Para cada um dos cidadãos `npc-00213` e `npc-00249`, as falhas de refeição passaram de **47 para uma**. Ambos terminaram com caixa zero e fome 100 nos dois modos. A CPU total dos processos foi **294,36 s sem ARP e 336,38 s com ARP**. Esses tempos incluem carga, verificações, instrumentação e exportação e correspondem a um par de execuções. [Resultado sem ARP](historical-final-off.json) · [Resultado com ARP](historical-final-on.json).

Planeamento geral de longo prazo e cobertura de novas ações importantes e vitais continuam parciais. A próxima investigação deverá medir quais decisões explicam a maior incidência de fome nas regiões afetadas. [Recomendações](recommendations-phase10.md).

No dia 30, as páginas do ARP representavam 6.822.684 bytes (2,92% dos bytes referenciados). O ledger e os recibos somavam 177.716.464 bytes (75,94%). No replay 7→8, a criação do contexto de recuperação concentrou 19,50% do tempo amostrado. [Páginas do checkpoint](page-attribution-day30.md) · [Perfil de execução](replay-profile-attribution.json) · [Dados brutos dos ensaios](raw-final/README.md)
