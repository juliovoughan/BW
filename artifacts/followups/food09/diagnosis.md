# Fase 09 — investigação da fome

O bloqueio de refeições do ARP contribuiu para o agravamento inicial. O replay isolou o veto de refeição e reproduziu o ciclo de viagens inúteis. A correção eliminou o ciclo observado e, aplicada desde o início, reduziu a proporção de residentes com fome grave de 68,06% para 21,05% às 7h do dia 30. O ensaio com o horário das lojas identificou separadamente o efeito da hora de fecho sobre a subida da fome durante a última noite do ensaio original.

Reproduzimos dois mecanismos que impediam os residentes de comer. O bloqueio de novas tentativas após uma falha desconhecida atrasava refeições e, para alguns trabalhadores, desencadeava viagens repetidas entre casa e trabalho. Corrigimos essa regra e confirmámos o efeito numa simulação a partir do mesmo estado. Na última noite do ensaio, as lojas fecharam quando milhares de residentes se aproximavam de precisar de outra refeição. Prolongar apenas a abertura por uma hora nessa cópia da cidade reduziu de 2.041 para 180 os residentes com fome crítica na manhã seguinte.

## Defeito reproduzido

A rotina de alimentação aceita uma compra regional, enquanto o contexto do ARP só conhece diretamente a abertura e o stock das lojas ao alcance de observação. A falha de uma refeição por fecho de uma loja distante chega ao cidadão como `UNKNOWN_FAILURE`. O ARP aplicava a espera dessa tentativa à ação de comer inteira. Reabrir a loja fora do raio de observação não atualizava o contexto que mantinha a espera. Assim, uma transação que a economia já podia aceitar continuava excluída da rotina.

O teste usa uma loja abastecida, um cidadão faminto com dinheiro e sem alimento próprio, e uma casa a mais de 200 metros da loja. A compra falha no primeiro minuto simulado e a loja abre quatro minutos depois. O planeador económico aceita a nova compra após a abertura. Ao minuto 22, o cidadão tinha feito zero refeições com a revisão original e uma com a correção. O teste usa a rotina normal de compra e consumo e verifica a integridade do mundo e a conservação económica. [Teste](../../../tests/food-retry-regression.test.ts) · [Antes](guard-regression-before.log) · [Depois](guard-regression-after.log)

A alteração permite voltar a considerar uma refeição de rotina sem alvo específico quando a última causa é desconhecida e o cidadão tem saldo positivo. Preço, stock, abertura e segurança continuam a ser verificados no percurso normal. As restrições de caixa zero e de tentativas com alvo conhecido permanecem. O restabelecimento da escolha da ação respeita as prioridades do cérebro do cidadão. [Regra alterada](../../../packages/core/src/recovery/planning.ts)

## Dimensão do bloqueio no checkpoint

Às 07:00 do dia 29, entre residentes vivos com fome ≥90 em condições locais seguras, foram encontrados 1.764 casos em que o planeador de refeição aceitava uma compra paga, mas o ARP ainda bloqueava a ação. Todos estavam fora do raio de observação da loja e tinham uma falha alimentar de causa desconhecida. Desse total, 1.687 estavam a socializar e 77 estavam em pausa. A medição conta opções bloqueadas naquela fotografia. Cada refeição dependeria também de quando o cidadão voltasse a decidir, do que escolheria e dos recursos ainda disponíveis. [Inspeção](checkpoint29-observations.json) · [Script](checkpoint-observations.mjs)

## Viagens repetidas entre casa e trabalho

No início do dia 5, quatro cidadãos do centro urbano repetiam o mesmo circuito. Em casa, a falha alimentar desconhecida bloqueava a refeição e a rotina escolhia trabalhar. Ao chegar, observar o mercado mudava o contexto e desbloqueava temporariamente a refeição, apesar de o mercado estar vazio. A rotina mandava-os para casa para comer. Ao chegarem, voltava a aplicar a espera e enviava-os novamente para o trabalho.

Em cinco horas, a versão original iniciou 91 viagens por cidadão nesses quatro casos e nenhum comeu. Ao repetir as cinco horas do mesmo checkpoint com a correção, cada um fez uma viagem e uma refeição. O consumo real na cidade passou de 2.730 para 2.888 unidades e a fome ≥90 ao meio-dia caiu de 686 para 521 residentes. Os dois percursos verificaram o mesmo hash de origem, a integridade e a conservação económica. [Captura e reprodução das deslocações](travel-trace/README.md)

## Três execuções a partir do mesmo checkpoint

Os três processos verificaram os mesmos 227.415.107 bytes do estado inicial e o SHA-256 `7c100d0f716a280b515cb16de8d249608adba8018209b0144a03cd252d8a6299`. Cada processo avançou 1.440 minutos numa cópia, com o ARP ativo, e verificou integridade e conservação. O controlo reproduziu o SHA-256 final selado da Fase 09 `537c7799e498445a8f90686bc95d202a985ca06ac29cac9108c30aecc245333f`.

| Variante | Unidades consumidas | Pontos de nutrição | Tentativas de refeição falhadas | Residentes com fome ≥90 às 07:00 | Fome média às 07:00 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Controlo original | 5.941 | 237.640 | 5.603 | 2.041 de 2.999 | 89,79 |
| Correção para falha desconhecida | 5.941 | 237.640 | 8.532 | 2.041 de 2.999 | 90,13 |
| Supressão do bloqueio de refeição | 5.941 | 237.640 | 9.567 | 2.041 de 2.999 | 90,13 |

O número de unidades foi obtido pela diferença do consumo acumulado. A variante experimental de supressão mantém o cálculo do bloqueio, o planeamento do ARP e as restantes ações. Omite somente a atribuição de `context = { ...context, blockedMeal: true }` antes da escolha da rotina em `PopulationEngine`. Aumentar a frequência permitiu mais tentativas falhadas neste dia. Os valores finais de fome grave e consumo são iguais, apesar de diferenças de comportamento registadas no estado completo. A experiência abrange apenas o último dia de um mundo que já tinha acumulado 29 dias com as regras originais. [Controlo](day30-control.json) · [Correção](day30-narrow.json) · [Supressão do bloqueio](day30-bypass.json)

As amostras horárias mostram que o bloqueio atrasava parte do consumo. Às 08:00 a correção já acumulava 880 unidades a mais que o controlo. A diferença desapareceu até às 09:00. Voltou a haver uma vantagem de 549 unidades às 12:00, anulada até às 13:00. Nas três variantes, o consumo atingiu o total de 5.941 unidades às 21:00 e ficou estável nas dez horas seguintes.

| Hora | Consumo acumulado no controlo | Consumo acumulado nas duas intervenções |
| --- | ---: | ---: |
| 08:00 | 1.991 | 2.871 |
| 09:00 | 2.883 | 2.883 |
| 12:00 | 3.769 | 4.318 |
| 13:00 | 4.924 | 4.924 |
| 21:00 | 5.941 | 5.941 |
| 07:00 do dia seguinte | 5.941 | 5.941 |

## Porque a fome disparava de madrugada

No último ciclo, a Fase 09 consumiu 2.003 unidades das 11:00 às 13:00 e só 170 das 17:00 às 21:00. A Fase 08 consumiu 808 e 1.420 unidades nos mesmos intervalos. Dos 1.518 residentes em comum que passaram para fome ≥90, 1.507 tiveram a última refeição mais cedo na Fase 09. O adiantamento mediano nesse grupo foi de 370 minutos. Às 21:00, muitos cidadãos da Fase 09 voltaram a atingir o limiar de refeição dos seus cérebros. As lojas fechavam nessa altura e a compra era validada apenas no fim de uma ação de 20 minutos. Até às 22:00 foram registadas 1.881 tentativas falhadas e nenhum consumo.

Uma quarta execução confirmou causalmente este mecanismo no último ciclo. Depois de verificar o mesmo checkpoint do dia 29, o ensaio mudou apenas o fecho dos cinco mercados de 21:00 para 22:00. O consumo real subiu de 5.941 para **7.835 unidades** e a fome ≥90 à abertura seguinte caiu de 2.041 para **180 pessoas**, ambas em 2.999 residentes. A fome média desceu de 89,79 para 64,97. Do aumento de 1.894 unidades, 1.879 foram consumidas entre as 21:00 e as 22:00. A intervenção conservou a contabilidade dos bens e do dinheiro e permitiu que as compras efetivamente fossem concluídas antes do fecho. [Resultados](day30-close-at-22.json) · [Alteração experimental](close-at-22.patch)

O resultado identifica a perda da janela de compra como causa da maior parte da fome crítica no último ciclo testado. A comparação horária localiza o adiantamento das refeições que criou esse desencontro. A extensão do horário foi uma intervenção de diagnóstico e a regra de fecho da engine continua às 21:00. A investigação da divergência ao longo do mês usa ensaios separados. [Análise horária detalhada](hourly-comparison.md)

## Causa do agravamento inicial

O ensaio de 72 horas retomou o mesmo checkpoint do dia 2 em três processos. O controlo reproduziu o hash selado do dia 5. Desligar o ARP reduziu os casos de fome ≥90 de 1.407 para 918. Retirar apenas o veto de refeição, com o resto do ARP ativo, reduziu-os para 901. As duas variantes consumiram mais 639 unidades durante o período. A supressão do veto eliminou o excesso de fome grave observado naquele checkpoint em comparação com a Fase 08. Retirá-lo por completo também elevou as tentativas falhadas de 17.856 para 54.584, pelo que essa variante serviu apenas de controlo experimental. [Método, resultados e logs](onset/README.md)

## Ensaio corrigido de 30 dias

O ensaio com a correção específica completou 30 dias a partir do mesmo hash inicial. O consumo aumentou de 162.723 para 168.673 unidades. Às 7h do dia 30, havia 627 de 2.979 residentes com fome ≥90, contra 2.041 de 2.999 na versão original. Nas 720 observações horárias comparáveis, a prevalência ponderada passou de 13,78% para 8,89%. Foram 319 horas com menos fome grave, 79 iguais e 322 com mais. A melhoria global coexistiu com recaídas a algumas horas e em alguns dias. Foram registadas 186.473 operações de viagem, contra 267.452, e 328.041 falhas de recuperação de todos os tipos, contra 158.778. A correção teve um custo em novas tentativas, mesmo com menos viagens. O ensaio original da Fase 08 apresentou 6,94% no mesmo período. [Comparação completa](corrected-comparison.md) · [Evidência do ensaio corrigido](corrected/)

## Validação

`npm run check` passou com **616 testes em 90 ficheiros**, TypeScript, catálogos e build. Os 26 testes focados também passaram, incluindo as verificações da regra financeira. A falha isolada da regressão antes da mudança está preservada. Os ensaios de um dia completaram o intervalo e as invariantes, com o impacto alimentar indicado na tabela. [Comando](full-check.command.json) · [Saída](full-check.stdout.log)

A leitura integral do save final reproduziu o hash `fc710a4f66dc7ad7598d4bc5ef0f67bcf234db497b0910306c7404a7efbc98fb` e os 228.785.971 bytes. A leitura verificou integridade, conservação, RNG e fila do scheduler. [Leitura final](corrected-readback.json)

O texto e o manifesto da entrega original ficam preservados. O TXT consolidado reúne essa entrega e os resultados deste complemento. [Changelog de origem](../../../CHANGELOG_FASE_09.txt) · [Manifesto original](../../phases/phase-09/assets.sha256) · [TXT consolidado](../../../CHANGELOG_FASE_09_COMPLETO.txt)
