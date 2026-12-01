# Fase 14 — Progresso

## Registo da abertura

**14.0 — Architecture Audit & Master Execution Plan.** Abaixo está a sequência de execução.

Em 27 de novembro de 2026 foi congelada a referência `main@e84bfdf94d3ff46f2df010ca7a8cdc13e90352ef`. O estado inicial dos ficheiros rastreados e não ignorados estava limpo. Foram localizados o prompt atual, os relatórios 01–13 e a auditoria transversal no Git. Os ensaios populacionais arquivados da Fase 13 servem como evidência histórica.

## Operações registadas durante a auditoria

| Operação | Requisitos | Estado e evidência inicial | Comando e retoma |
| --- | --- | --- | --- |
| Congelar e verificar a baseline | BW14-AUD-001 a BW14-AUD-003 | Node v24.19.0, npm 11.9.0, 2 CPUs efetivas, 8 GiB de limite cgroup, 56.365.056 B livres no overlay à entrada | `git status --porcelain=v1; git rev-parse HEAD` e `npm run check`. Se interrompido, arquivar o log parcial e reiniciar a verificação a partir da mesma árvore de código. |
| Auditoria de runtime | BW14-AUD-004 a BW14-AUD-013 | Revisões paralelas de ações e fila, save e cache, regressões, bypasses e backlog, LOD e workloads | Inspecionar módulos e testes com `rg -n`. Um rastreio dirigido de fila pode executar via `node --import tsx` sob a baseline. Guardar comando, versão e saída com o rastreio. |
| Inventário, plano, verificação documental e handoff | BW14-AUD-014 a BW14-AUD-022 | Identidades de auditoria reservadas pela ordem da secção 25 do prompt | Fechar após revisão das ligações, critérios de aceitação e diff de produção; executar `git diff --check`. |

Diretório da auditoria: [14.0-audit](14.0-audit/). A Etapa 14.1 aguarda autorização explícita.

## Verificação registada

`npm run check` terminou com código 0 em 27 de novembro de 2026, com 757 testes em 116 ficheiros. Foram guardados a configuração e o log original. A auditoria foi retomada em 28 de novembro a partir da árvore equivalente. [Baseline](BASELINE.md) · [Log](14.0-audit/checks.log)

Em 28 de novembro foram registados os limites para prosseguir com escala, incluindo capacidade persistente e aceitação do workload pelos runners. O protocolo, plano mestre e matriz de testes foram gravados enquanto as auditorias especializadas prosseguiam. [Bloqueios](BLOCKERS.md) · [Plano](MASTER_PLAN.md) · [Matriz](TEST_MATRIX.md)

### Verificação dirigida da auditoria

Em 28 de novembro foi executado `npm test -- tests/action12-runtime.test.ts tests/action13-cache.test.ts tests/action13-food.test.ts tests/action13-planner.test.ts tests/action13-recovery.test.ts tests/cache07.test.ts tests/cts07.test.ts` para BW14-AUD-004 a 007 e 010 a 011. A suíte completa do dia 27 já passou com o mesmo código. A saída separada permite examinar as regressões de contrato, PNS, ARP e cache. Se interrompido, repetir este comando e arquivar o log da tentativa anterior.

A verificação dirigida terminou com código 0 (69 testes em 7 ficheiros). O rastreio controlado confirmou execução de ações heterogéneas quando já submetidas e a reconstrução das janelas de trabalho na Fase 13. Uma sonda da admissão em fila cheia preserva a reprodução de uma lacuna de retenção; o código auditado mantém-se como referência. [Log dirigido](14.0-audit/focused-checks.log) · [Rastreio](14.0-audit/action-queue-audit.md) · [Retenção](14.0-audit/canonical-derived-audit.md)

## Encerramento e retoma

**14.0 COMPLETE.** O mapa de runtime, os 22 critérios auditados, o inventário histórico e o plano estão arquivados. Nesta entrega, as sondas limitaram-se a casos diagnósticos. A auditoria mantém a implementação de produção da baseline. [Resumo](14.0-audit/goal-summary.md) · [Verificação](14.0-audit/verification.log)

**Etapa ativa seguinte: nenhuma.** Quando 14.1 for explicitamente autorizada, ler o handoff, verificar novamente o destino de armazenamento, localizar os checkpoints e estabelecer a instrumentação/retoma da candidata antes do replay comparável. [Handoff](14.0-audit/handoff-14.1.md) · [Bloqueios](BLOCKERS.md)

## 14.1 — Em execução

Autorizada pelo adendo de pré-condições. Em 28 de novembro foi aberto BW14-DIAG-003, com prioridade na capacidade persistente. O runner, piloto, replay oficial, análise e intervenções seguem a ordem do adendo. A nota de progresso anterior descreve o estado à saída da 14.0. [Plano de armazenamento](14.1-diagnostics/storage-plan.md)

Storage preflight concluído. O checkout esparso em 15 cópias já rastreadas elevou o espaço persistente para 3,07 GiB. A validação integral de três checkpoints históricos selecionados está em curso antes das alterações do runner. Serão usadas as fontes Phase12 dia 2/dia 4 e Phase11 com lotes dia 2 para contrastes controlados. O ensaio oficial nasce de novo em cada workload, com a mesma seed e estado inicial equivalente. [Preflight](14.1-diagnostics/storage-plan.md)

Passo 2 concluído. Três checkpoints selecionados foram hidratados e reproduziram o hash portátil nativo. As duas migrações Phase12→Phase13 dos checkpoints de dias 2 e 4 passaram no avanço mínimo e conservaram os componentes verificados. A implementação do runner e dos observadores está em curso. [Validação integral](14.1-diagnostics/checkpoint-validation.md)

Piloto de retoma e neutralidade em preparação. Executar `tools/audit/phase14-run.ts` com 100 habitantes, seed `phase06-endurance-v1`, 2 dias, cada workload 12/13. Para a variante observada, limitar a primeira tentativa com `--max-blocks 1` e retomar em novo processo. Comparar com a variante `--observe false` integral por hash. O piloto dirigido usa `tools/audit/phase14-pilot.ts` e confirma a cadeia compra–falha–retoma. Os resultados oficiais recebem diretório distinto. [Procedimento](14.1-diagnostics/runner-procedure.md)

A primeira tentativa do piloto confirmou o checkpoint do dia 1 em `phase12`. A retoma foi rejeitada porque entrou a versão final do observador de alimentação entre processos. O manifesto e o checkpoint foram preservados em `/workspace/phase14-runs/14.1/pilot-source-change`. O ensaio recomeçou num destino novo com todos os instrumentos congelados. [Rejeição de mistura de versões](14.1-diagnostics/pilot-source-change.log)

A primeira versão estável do piloto neutro confirmou igualdade de hash nos dois workloads e retoma em processo novo. A revisão de cobertura encontrou um campo adicional verificável: ofertas locais, relatórios recebidos e compras apenas planeadas. As amostras PNS/checkout foram ampliadas com essa projeção de leitura. A matriz curta será repetida com o fingerprint final antes do replay oficial.

Piloto final aprovado. Em cada workload, o caso observado retomado e o caso contínuo sem observação coincidiram em bytes e SHA-256. A cadeia confirmou 49 amostras contíguas e duas tentativas observadas. A cena controlada passou com a instrumentação final, incluindo ofertas observadas e alimento apenas planeado. Foram reconciliadas as admissões, chegadas e cancelamentos com os contadores do mundo. [Piloto neutro](14.1-diagnostics/pilot-neutral.json) · [Piloto dirigido final](14.1-diagnostics/pilot-knowledge.json)

### Replay oficial iniciado

BW14-DIAG-003. O par usa 3.000 residentes, seed phase06-endurance-v1, cinco dias, início lógico 420, alvo 7.620, blocos de 1.440 minutos e horários, produção e recuperação do cenário de referência. Processos sequenciais, primeiro phase12 e depois phase13, com 3,1 GiB de espaço observado antes do lançamento. Comandos e retoma estão documentados. Os manifestos, checkpoints e logs brutos residem em `/workspace/phase14-runs/14.1/{phase12,phase13}`. Até confirmar as duas fronteiras finais, o ensaio oficial permanece em curso. [Replay](14.1-diagnostics/replay-design.md) · [Comandos](14.1-diagnostics/runner-procedure.md)

O braço `phase12` confirmou dois dias, com hash do minuto 3.300 idêntico ao checkpoint histórico (`ca043d45…`). Cada ficheiro horário depois da fronteira confirmada continua identificado como tentativa até receber checkpoint. A decomposição histórica das cinco seeds será reproduzida separadamente após o par oficial, com igualdade aos hashes e contadores horários originais, para distinguir a diferença histórica da nova escala de 3.000.

Os dois braços oficiais terminaram no minuto 7.620 com estado `PASSED`, 120 horas pós-origem e seis checkpoints cada. As viagens foram decompostas, a análise alimentar produziu as séries e casos, e o ARP reconciliou 100% do diário nos dois braços. A repetição suplementar de 300×3 dias nas cinco seeds está em curso. [Viagens](14.1-diagnostics/travel-official.json) · [Alimentação](14.1-diagnostics/food/food-analysis.md) · [Diário ARP](14.1-diagnostics/arp-analysis.json)

A intervenção parte do checkpoint Phase12 do minuto 3.300. O controlador cria duas cópias descartáveis do mesmo código, e a candidata difere numa única condição que habilita o recálculo de previsão no balcão para PNS em phase12. Mantém o workload, fila, suspensão, trabalho, stock, conhecimento, orçamento e RNG. O alvo inicial é o fim do dia 4 (6.180). Os testes dirigidos são reexecutados antes dos braços. `/workspace/phase14-runs/14.1/controlled-checkout` conserva saída e retoma. [Plano de espaço](14.1-diagnostics/storage-plan.md)

Concluída a repetição suplementar: os dez casos reproduziram, hora a hora, o contador histórico e, no fim, o hash e os bytes originais. Confirmou-se que 800 das 1.231 pernas adicionais eram compras PNS e 480 regressos da rotina a casa, com compensação nos outros destinos. [Viagens históricas](14.1-diagnostics/travel-analysis.md)

Restauro integral dos dois checkpoints oficiais finais confirmado com hashes, bytes e conservação exatos. A intervenção dirigida ARP também passou: partindo da mesma save `phase12`, o controlo criou prazos fila/ARP de 451/661 para o mesmo stockout. A confirmação coordenada produziu 661/661, sem alteração de saldo ou stock. [Restauro oficial](14.1-diagnostics/official-restore.json) · [Sonda ARP](14.1-diagnostics/arp-intervention.json)

O controlo da intervenção chegou a 6.180 e reproduziu o hash oficial e histórico `feba244d…`. Isso confirma que as cotações-sombra em processo separado preservaram o estado no trecho validado. O primeiro checkout elegível com diferença ocorreu no minuto 3.318, com cotação de 3 pães por 1.470 cents contra 1 por 490 cents nas mesmas condições. O braço que aplica a alteração isolada está em execução. O arquivo das árvores de diagnóstico está preservado para retoma. [Intervenção](14.1-diagnostics/intervention-procedure.md) · [Checks](14.1-diagnostics/checks.log)

**14.1 COMPLETE.** As duas variantes da intervenção confirmaram 6.180. O controlo coincidiu com a execução oficial e histórica. No mesmo estado anterior ao primeiro checkout, as cotadas e pagas mudaram de 3 para 1 e de 1.470 para 490 cents. O quarto dia passou de 29.096 para 16.297 observações críticas com a regra isolada. O resumo reúne a validação operacional, achados e hipóteses abertas. Nenhuma etapa de implementação está ativa. A 14.2 aguarda autorização. [Relatório](14.1-diagnostics/goal-summary.md) · [Checkout](14.1-diagnostics/checkout-findings.md) · [Handoff](14.1-diagnostics/handoff-14.2.md)

## 14.2 — Em execução

Em 29 de novembro de 2026, o utilizador autorizou a Etapa 14.2 e aprovou os critérios e a matriz das secções 13, 14 e 16 das diretivas GPT/Claude. O checkout limpo avançou por fast-forward para `c01dfb0`, preservando as quatro revisões publicadas. Foram congelados os comparadores e o seed urbano suplementar e registado o preflight. Os requisitos ativos são BW14-FOOD-001, BW14-FOOD-002 e BW14-ARP-002. [Desenho](14.2-stabilization/experiment-design.md) · [Matriz](14.2-stabilization/matrix.json)

Validação inicial com `npm run check` no runtime inalterado. O piloto usa o runner de `phase13` com compactação reversível dos checkpoint blobs e diários em destinos novos. A preparação Wetland restaura o checkpoint do dia 2 do controlo oficial e volta a cruzar as fronteiras dos dias 3 a 5 para confirmar hashes. Os originais da 14.1 são preservados.

O piloto compactado em `phase13` preservou os 323.239 bytes e o SHA-256 portátil da execução contínua sem observação. O teste dirigido demonstrou uma retoma prematura quando o primeiro lote FEFO vence à fronteira de checkout e refeição. A candidata `ab59562` mantém a suspensão perante esse lote observado, e a reposição utilizável liberta o pedido com uma única compra. Os 40 testes dirigidos passaram. A prova de pressão de fila eliminou o resultado de uma compra já paga, mas a meta concluiu com a posse efetiva e sem novo débito. A retenção geral permanece BW14-QUEUE-004. [Piloto](14.2-stabilization/runner-pilot.json) · [Falha reproduzida](14.2-stabilization/fefo-before.log) · [Regressões](14.2-stabilization/fefo-after.log) · [Fila](14.2-stabilization/queue-retention.json)

Próximo ensaio registado: piloto da candidata, seguido pelos 14 braços aprovados. Destino persistente `/workspace/phase14-runs/14.2/matrix`, controlo congelado em `4e41e24` e candidata em `ab59562`, cada um com o mesmo driver. Lançar a partir da raiz do projeto com `node --import tsx tools/audit/phase142-matrix.ts --directory /workspace/phase14-runs/14.2/matrix --control /workspace/phase14-runs/14.2/control-source --candidate /workspace/phase14-runs/14.2/candidate-source`. O controlador conserva logs e retoma os braços incompletos da mesma matriz. No par urbano histórico, a fronteira do dia 5 termina a primeira tentativa e o mesmo comando confirma os dias 6–7 por novo processo. [Configuração](14.2-stabilization/matrix.json) · [Runner](14.2-stabilization/runner.md)

O primeiro replay focal Wetland repetiu as observações horárias oficiais e os hashes até ao dia 4. Dois restauros divergiram no hash portátil do dia 5, com o mesmo número de bytes. A perícia reproduziu o hash divergente mudando apenas a ordem de `targetId` em 11 objetivos profissionais, com todos os valores, RNG e scheduler iguais. O protocolo exige igualdade exata em retoma. O coordenador da primeira matriz foi pausado após os dez braços pequenos e o arranque do controlo urbano, que continua até à sua fronteira de retoma. Os braços concluídos e os seus manifestos ficam preservados. Uma nova candidata, após prova antes/depois, terá destinos separados. Os controlos com a revisão e instrumentação idênticas serão reutilizados.

A regressão dirigida do motor de objetivos reproduziu a divergência portátil e passou com `c9aae26`. A mesma revisão passou no piloto com retoma em processo novo. A matriz final está em `/workspace/phase14-runs/14.2/matrix-final`. Os cinco controlos pequenos e o controlo urbano histórico são acedidos por ligações aos destinos originais, preservando dados e tentativas. A retoma utiliza o comando abaixo quando não houver outro processo a escrever no mesmo braço. O ensaio pequeno suplementar da primeira candidata está preservado com as duas revisões explícitas. [Provas](14.2-stabilization/review-for-claude.md) · [Wetland](14.2-stabilization/wetland/README.md)

```sh
cd /workspace/blackwater-engine
export NODE_OPTIONS=--max-old-space-size=5120
bw142_root=/workspace/phase14-runs/14.2
node --import tsx tools/audit/phase142-matrix.ts \
  --directory "$bw142_root/matrix-final" \
  --control "$bw142_root/control-source" \
  --candidate "$bw142_root/candidate-final-source"
```

Os cinco pares finais de 300 habitantes confirmaram seis dias e os gates numéricos. Os totais de fome crítica, tentativas ARP falhadas e pernas de compras PNS coincidiram por seed. A retoma sem observador do dia 5 ao dia 6 do caso histórico da candidata reproduziu os SHA-256. À saída desta validação, o controlo urbano histórico seguia normalmente. [Resultados pequenos](14.2-stabilization/final-small-summary.json.gz) · [Prova de retoma](14.2-stabilization/final-small-restart.jsonl)

O controlo histórico urbano reproduziu hora lógica, revisão mundial, bytes e SHA-256 nos seis checkpoints até ao dia 5 da 14.1. A primeira invocação terminou no limite de blocos planeado e o controlador confirmou a retoma em processo novo. O teste de produção e build encerrou com 775 testes aprovados. [Fidelidade ao controlo](14.2-stabilization/control-historical-equivalence.json) · [Fronteira do dia 5](14.2-stabilization/control-interim-day5.json) · [Verificação completa](14.2-stabilization/checks.log)

**Retoma em 30 de novembro de 2026.** O controlo histórico estava `PASSED` no dia 7 e a candidata estava `INCOMPLETE` no dia 1. A tentativa da candidata tinha manifesto com checkpoint confirmado e ficheiro de início, sem recibo de fim. O identificador do boot mudou e o processo anterior já não existia. Não há prova da causa de término. Os manifestos e diários antigos foram preservados. A candidata retomou em novo processo com quatro blocos até ao dia 5, ponto de nova retoma até ao dia 7. A segunda seed iniciou o seu par independente. A execução usou duas CPUs permitidas distintas e a mesma cota do ambiente de 2 CPUs e 8 GiB, com braços sequenciais na segunda seed. Os tempos de parede e CPU entre condições de afinidade/concorrência diferentes são descritivos. O destino conserva 1,8 GiB livres à entrada.

```sh
cd /workspace/blackwater-engine
export NODE_OPTIONS=--max-old-space-size=5120
bw142_root=/workspace/phase14-runs/14.2
taskset -c 1 node --import tsx tools/audit/phase142-matrix.ts \
  --directory "$bw142_root/matrix-final" --control "$bw142_root/control-source" \
  --candidate "$bw142_root/candidate-final-source" --scenario urban-historical
taskset -c 2 node --import tsx tools/audit/phase142-matrix.ts \
  --directory "$bw142_root/matrix-final" --control "$bw142_root/control-source" \
  --candidate "$bw142_root/candidate-final-source" --scenario urban-second
```

A candidata histórica alcançou o dia 5 e retomou para os dias 6–7. As 120 observações horárias reproduzem os totais diários de fome e de estado terminal do controlo, incluindo 16.077/72.000 no dia 4 e 18.813/72.000 no dia 5. As 32.723 falhas ARP e as 23.287 repetições coincidem. O controlo de `phase13-wetland` confirmou os cinco dias e a candidata da mesma seed está em execução. [Fronteira intermédia](14.2-stabilization/historical-day5-interim.json)

As 14 execuções terminaram com `PASSED`. A avaliação confirmou 124 gates em sete pares e 2.016 horas pós-origem. A série horária e os relatórios completos estão publicados. A leitura final, o replay dirigido entre checkpoints da candidata urbana e a verificação da última revisão do avaliador seguem separadamente. [Estado da matriz](14.2-stabilization/matrix-status.json) · [Reprodução](14.2-stabilization/reproduce.md)

A leitura dos quatro checkpoints urbanos finais confirmou SHA-256, tamanho, relógio, conservação e integridade. A verificação após a revisão do avaliador passou com 776 testes. O replay de 24 horas da candidata a partir do dia 4 está no último passo de validação. [Resumo](14.2-stabilization/goal-summary.md) · [Restauros](14.2-stabilization/urban-final-readback.jsonl) · [Verificação final](14.2-stabilization/final-checks.log)

**14.2 COMPLETE tecnicamente em 30 de novembro de 2026.** O replay independente restaurou o dia 4 da candidata urbana histórica e reproduziu o SHA-256 portátil e os 134.921.408 bytes do dia 5 sem observador. BW14-FOOD-001, BW14-FOOD-002 e BW14-ARP-002 estão `VERIFIED` para esta etapa. Nenhuma exceção de gate foi aplicada. A revisão externa foi preparada. A 14.3 aguarda autorização explícita. [Replay](14.2-stabilization/urban-candidate-day4-5-restart.jsonl) · [Relatório externo](14.2-stabilization/review-for-claude.md) · [Handoff](14.2-stabilization/handoff-14.3.md)

## 14.3 — Em execução

O utilizador autorizou a Etapa 14.3 em 30 de novembro de 2026. A `main` avançou para `7ef03ae`, com a diretriz e os adendos incorporados. A árvore de código e dependências permanece idêntica ao runtime `c9aae26`. Entrada limpa, Node 24.19.0, cota de 2 CPUs, limite de 8 GiB e cerca de 1,6 GB livres. A verificação inicial usa `npm run check`, com log local em `/workspace/phase14-runs/14.3/baseline.log`. A primeira correção é BW14-QUEUE-004, seguida do desenho da geração e revalidação da sequência. [Desenho](14.3-action-queue/queue-design.md)

A baseline passou com 776 testes em 121 ficheiros, TypeScript, validação de conteúdo e build. A admissão com capacidade cheia já preserva o resultado ainda lido pelo objetivo em `phase13`. A prova dirigida tem oito intenções vivas, um resultado protegido e recusa da nona intenção viva comum. O checkout real fez um único débito de 600 cêntimos e transferiu três pães. Ambos os checkpoints retomaram em processos novos. A diferença portátil nas duas fronteiras consiste apenas no resultado `npc-00003:intent:1` e foi projetada contra a baseline. Depois da poda no minuto 422, os hashes completos coincidiram. O teste de capacidade repetiu 24 ciclos. [Baseline](14.3-action-queue/baseline.log) · [Teste vermelho](14.3-action-queue/retention-before.log) · [Checkpoints](14.3-action-queue/retention-checkpoints.json)

A fila experimental prepara pedidos de rotina e aprovisionamento com dois limites independentes. Um rastreio autónomo ligou refeição, aproximação e turno por IDs canónicos. A revisão do turno antecipado reproduziu quatro partidas no horário antigo com o mesmo empregador. A candidata consulta o contrato antes da aproximação e a regressão verifica chegada no horário atualizado. [Desenho](14.3-action-queue/queue-design.md)

O preflight da matriz confirmou a integridade dos seis manifestos históricos publicados e as respectivas séries de limites. O piloto precede os ensaios oficiais. A execução mantém um braço de cada vez em `/workspace/phase14-runs/14.3/matrix` e o mesmo comando retoma um braço compatível interrompido. [Comandos](14.3-action-queue/reproduce.md)

A candidata `f3ef873` passou `npm run check` com 788 testes em 126 ficheiros. Os três braços do piloto confirmaram o mesmo SHA-256 em todas as fronteiras, com retoma num processo novo após limpeza. A matriz oficial começou às 20h08 UTC, com um braço a executar de cada vez. [Verificação](14.3-action-queue/checks.log) · [Piloto](14.3-action-queue/pilot-evaluation.json) · [Revisão em curso](14.3-action-queue/review-for-claude.md)

Os 25 braços de 300 habitantes passaram até ao dia 6, nas cinco seeds, com 175 fronteiras iguais às da 14.2. O par sob política 3 também igualou as sete fronteiras com e sem retoma do dia 3. O primeiro braço de 3.000 habitantes começou às 20h28 UTC. A matriz urbana mantém a etapa em validação. [Matriz de 300 e retoma](14.3-action-queue/matrix-small-and-restart.json.gz)

O braço urbano de profundidade 1 completou os sete dias às 20h59 UTC e verificou oito fronteiras portáteis idênticas à 14.2. Os quatro requisitos da fila têm provas dirigidas e a equivalência de escala foi confirmada. A etapa mantém-se ativa enquanto decorrem as duas experiências de comportamento. O primeiro braço experimental parte do mesmo estado inicial em profundidade 3. [Equivalência urbana](14.3-action-queue/urban-b1-equivalence.json)

**14.3 COMPLETE tecnicamente em 30 de novembro de 2026.** O último braço urbano terminou às 22h03 UTC. O avaliador verificou 33 braços e confirmou 35 recibos de processo sem sobreposição. As profundidades 3 e 5 ficaram dentro dos limiares de revisão nas duas janelas avaliadas. A configuração experimental aguarda decisão de adoção. A revisão externa e o handoff estão preparados. A Etapa 14.4 aguarda autorização explícita. [Relatório](14.3-action-queue/review-for-claude.md) · [Matriz](14.3-action-queue/matrix-status.json) · [Handoff](14.3-action-queue/handoff-14.4.md)
