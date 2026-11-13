# Fase 09 — resumo de implementação e evidências

**Estado desta edição: INCOMPLETE — runtime v2 congelado e validação completa aprovada; resistência principal de 30 dias em curso.** Este ficheiro não declara o ensaio prolongado concluído. A referência v1, os testes v2 e cada ensaio identificado ficam separados; nenhuma tentativa anterior é apagada.

## Baseline confirmado

Referência `ef6cc74`: **517 testes aprovados em 73 ficheiros**, typecheck, validação de conteúdo e build aprovados. O comando executou de 11 de novembro de 2026, 18:16:42 a 18:22:23 UTC. Evidência: [baseline.json](baseline.json), [manifesto do comando](baseline/reference-checks.command.json) e logs preservados. Isso não é um resultado da suíte final modificada.

## Revisões e resultados que não devem ser misturados

| Série | Fonte / estado | Evidência confirmada |
| --- | --- | --- |
| Baseline histórico desta fase | `ef6cc74`, regras anteriores ao ARP | 517/517 testes, 73 ficheiros; tipos, conteúdo e build aprovados |
| Revisão operacional v1 | `da2b19c`, fingerprint `987fc8aba10ce96e98c08cc02b3205bef6b1c112e1edf9221f33d9e03f16dfa4` | 586/586 testes em 81 ficheiros, tipos, conteúdo e build; mais três testes de journal e validação dos adaptadores executados separadamente |
| Revisão corrigida v2 | `8d6742e1287bcc26cc8d8d34be49ac891097f505`, fingerprint `35ffb74d90732afeeefc0934dfa2670c01c8984b80fd9eca66ebc5c3095a3e88`, 184 ficheiros | **605/605 testes em 87 ficheiros**, typecheck, conteúdo e build aprovados; inclui as regressões corretivas e as provas de persistência/caches |

Os ficheiros [vitest-frozen.json](checks/vitest-frozen.json), [frozen-regression.command.json](checks/frozen-regression.command.json), [vitest-journal.json](checks/vitest-journal.json), [final-adapters-journal.command.json](checks/final-adapters-journal.command.json) e [vitest-v2-corrective.json](checks/vitest-v2-corrective.json) mantêm o âmbito de cada execução anterior. Os 47 testes corretivos em seis ficheiros passaram antes da suíte completa v2; não são adicionados ao total 605. A prova final está em [validation-v2.json](validation-v2.json), [comando](checks/final-v2-regression.command.json) e [Vitest](checks/vitest-final-v2.json). A mudança de executor e as datas reais são preservadas; CPU/parede de épocas distintas não entram numa mediana comum.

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

A fonte da v1 foi preservada em `/workspace/blackwater-phase09-v1`. A retoma de referência exige esse checkout e a configuração original. A nova série v2 usa diretório próprio; não reinterpreta o mesmo manifesto com outra versão de regras.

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

A experiência privada foi cancelada intencionalmente e ficou **INCOMPLETE**, sem ser classificada como falha da engine. A candidata foi **REJEITADA para integração** e os resultados desfavoráveis ficaram preservados. Os cinco testes de invariantes da guarda passaram também no runtime sem a otimização. A revisão v2 mantém apenas as três correções descritas acima, sem estes atalhos. As medições de 12 e 13 de novembro pertencem a épocas diferentes do executor e não são agregadas numa mediana comum.

## Validação final e resistência

O comando completo v2 executou em **13 de novembro de 2026, 13:35:32–13:42:33 UTC**. Passaram **605/605 testes em 87 ficheiros**, typecheck, validação de conteúdo e build. Os avisos existentes do bundle/dependências permanecem identificados no log; aprovação não significa ausência de qualquer aviso. Os 517/73 pertencem ao baseline e os 586/81 à revisão v1.

| Ensaio v2 | Estado desta edição | Evidência / limite |
| --- | --- | --- |
| 1.000 cidadãos / um dia | **PASSED** | Um dia completo; [fonte e âncora](v2-source-and-anchor.json) |
| 3.000 cidadãos / alvo 30 dias | **EM EXECUÇÃO / INCOMPLETE** | Novo diretório `/workspace/blackwater09-runs/main-3000-v2-30d`; esta edição ainda não assinala um dia completo confirmado |
| 3.000 / sete dias e 30 dias | **PENDING** | Aguardam as respetivas fronteiras completas do novo ensaio |
| 10.000 cidadãos / um dia | **PENDING** | Não certificado por outro tamanho populacional |
| 3.000 / 60 dias adicionais | **PENDING / condicionado a recursos** | Nenhum resultado inferido da auditoria anterior |

A âncora v2 de 1.000/um dia tem **8.408.275 bytes** e hash `21888944e298462844cb9f5970ea7157f6c3760dccfa411ffff3b173de018c67`, igual ao primeiro dia v1. Esse intervalo inicial não teve ações falhadas de recuperação; a igualdade não prova que o comportamento posterior permaneça igual após as correções. Os ensaios v1 acima e os 60 dias da Fase 08 não substituem resistência v2. **Não medido aqui** não significa falha da engine; **incompleto** não significa aprovado. Cada estado final deve corresponder a uma execução identificada e a uma fronteira canónica confirmada.

Consultar [o protocolo e os comandos](../../../PHASE09.md), [o desenho](design.md), [os bugs](bugs.md) e [as recomendações](recommendations-phase10.md). Nenhuma evidência das fases anteriores foi reescrita.
