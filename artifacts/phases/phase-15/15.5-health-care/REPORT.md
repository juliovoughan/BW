# 15.5 · Ferimentos, repouso e cuidados na clínica (motor headless)

Branch local `work/15.5-health-care-claude-2026-12-11`, a partir de `e9d7faf8d8a75dcb2259c48b18c0cd1e8751743c` (candidato 15.4 em revisão). Nada foi integrado nem publicado; a branch de correção 15.4 e os outros checkouts não foram tocados. Estado: **para revisão**.

## Contrato

Opt-in: `Simulation.create({ spaces: true, services: true, care: true })` ou `Simulation.fromSave(save, { care: true })`. Exige serviços (15.4) e recusa com erro explícito sem eles. Sem a opção, `world.care` não existe, nenhum comando `care.*` é aceite e o save fica byte a byte igual.

`world.care = { version: 1, injuries, stats }`. Um ferimento (`Injury`) é o único registo: gravidade 1–3, `needMinutes` (480 × gravidade), `progressMinutes`, `restedMinutes`, `lastAt`, estado `open | healed | closed`, e, se tratado, `treatedAt`/`treatedBy` (id da reserva).

- **Ferimento simples e persistente, em tempo lógico.** `care.injure` (resolvedor atómico) cria o ferimento e desce a `health` existente do cidadão em 15 × gravidade. Um ferimento aberto por ator.
- **Capacidade de ação.** No motor de população, depois de decidir, um residente com ferimento aberto que escolheria `work`, `socialize` ou `explore` passa a `rest` (em casa). Come e abriga-se normalmente. A atividade já em curso não é interrompida; o limite aplica-se à próxima decisão.
- **Repouso.** Uma tarefa derivada `care:recover` (grelha fixa de 30 min, só existe enquanto houver ferimento aberto) executa `care.settle` para todos os abertos numa só proposta. Cada minuto conta 1 e, se o cidadão está a dormir, 2. A `health` sobe proporcionalmente ao progresso e volta ao valor anterior quando sara. Um `care.settle` repetido no mesmo minuto não credita nada.
- **Atendimento.** `Simulation.requestCare(actorId, workerId?)` apenas valida (ferimento aberto, ainda não tratado, serviço num edifício `clinic`) e chama `ServiceEngine.book`: local, trabalhador elegível e disponível, tempo e cobrança são as regras reais da 15.4. O tratamento acontece no resolvedor, na mesma transação em que `service.complete` faz a cobrança única: crédito fixo de 50 % do trabalho necessário, uma vez por ferimento (`treatedBy`). Reserva cancelada, interrompida, no-show ou sem fundos não passa por aí: nem trata nem cobra. Um segundo serviço concluído para o mesmo ferimento cobra como qualquer serviço 15.4, mas não trata outra vez.
- Morte do cidadão: o ferimento fecha como `closed` sem crédito.

Ficheiros: `packages/core/src/care/` (modelo, `CareDraft`, integridade), `packages/simulation/src/care/` (`CareEngine`), ligações em `resolver.ts`, `model.ts`, `validation.ts`, `runtime.ts`, `population/engine.ts` (um bloco de 3 linhas, só ativo com `world.care`).

## Provas

Implementação: commit `dec499f0fdc7cd4cf52a7242314f19f61f10cd82` (este relatório vem num commit seguinte). Windows, Node v24, `npm test -- <ficheiro>`.

- `tests/phase155-care.test.ts`, 10 testes pelo runtime: desligado por omissão/byte-idêntico; recusas sem mudança de estado; ferimento reduz a `health` e um residente ferido nunca começa trabalho enquanto o gémeo saudável trabalha (e dorme mais); identidade do livro de progresso (`progresso = tempo decorrido + minutos extra a dormir`) a cada liquidação e saúde calculada; determinismo (dois runs → mesmos bytes); atendimento real (trabalhador/local elegíveis, uma cobrança, um tratamento, crédito exacto de 50 %, segundo serviço não trata); cura acelerada pelo tratamento; cancelamento, interrupção (cliente sai) e no-show sem tratamento nem cobrança, e atendimento posterior trata uma vez; indisponibilidade (trabalhador ausente, não empregado, sem fundos, sem ferimento, sem serviço de clínica); recarga a meio do ferimento e a meio do atendimento (um minuto antes de concluir, e logo após o tratamento) iguais à corrida ininterrupta, 1 tratamento e 1 cobrança; redelivery de `care.settle` e morte.
- Mutação de sanidade: desligar o bloqueio de ação ou o tratamento no resolvedor faz falhar 5 dos 10 testes (restaurado depois).
- Sem regressão na 15.4/15.x: `phase154-services`, `-review-regressions`, `-fix-invariants`, `phase15-spaces`, `phase151-households`, `phase153-organizations`, `phase15-joined`, `phase15-lifecycle`: 67/67.
- Módulo desligado byte-idêntico em escala: `tools/audit/phase154-services-run.ts` 300 × 15 d, seed `phase154-scale`, neste código: hash `9eb6d94916a2f95bb7a42c9ff6e80473a934fdff39ca752ae9101d7cfc09d05e`, igual ao hash da 15.4 corrigida registado em `15.4-services/REPORT.md`.
- Escala 300 × 15 d (`tests/phase155-care-scale.test.ts`, opt-in; seed `phase155-scale`, `phase13`, avanços de 60 min), contínua e com restauro em processo após o dia 7: hash do mundo igual (`4dcb7c1f…ace7`) e igual hash diário em todos os 15 dias; 360 h; 60 ferimentos (58 curados, 2 abertos no fim, 0 fechados), 26 tratados, 28 reservas (26 concluídas, 2 canceladas), 20 800 cêntimos = 26 × 800 cobrados, uma entrada `Service: <id>` por reserva concluída, nenhuma cobrança em reservas não concluídas, `workStartedWhileInjuredSamples = 0`, 59 de 60 ferimentos com repouso (27 330 minutos creditados a dormir), restauro canónico byte a byte. Métricas compactas em `scale-run-300-15d-continuous.json` e `-resumed.json` (sem saves nem logs). Cura média sem tratamento 601 min vs. 463 min tratados: **não é uma comparação controlada** (gravidades diferentes); a comparação controlada está no teste dirigido.

## Limites e pontos para o operador

- **Clínica de fixture.** A cidade `phase13` não tem edifício `clinic`. Testes e corrida de escala re-rotulam a primeira loja com espaço público como `clinic` antes de ativar serviços (o mesmo caminho que a 15.4 já suporta). Não há geração de clínicas.
- **Ida à clínica.** Nos testes o ator é posto no local à maneira da 15.4; na corrida de escala é o harness que envia metade dos feridos por viagens reais e chama `requestCare`. Os NPC não procuram atendimento sozinhos (fora do âmbito aprovado).
- **Atividade em curso.** Um trabalho já iniciado não é cortado quando o ferimento começa (evita mexer em salários e nas retenções de serviços). Um clínico ferido não é recusado como trabalhador pelas regras 15.4; na prática é enviado a descansar a casa e a reserva é então interrompida pela regra de presença da 15.4. Se se quiser recusar explicitamente, é uma alteração à 15.4: não foi feita.
- **Gancho no resolvedor.** O tratamento depende de uma linha em `resolver.ts` depois de `service.complete` (só com `world.care` e edifício `clinic`). Nenhuma lógica de `packages/core/src/services/` foi alterada.
- **Suite completa** (`npm test`, neste código): 904 passaram, 2 ignorados, 36 falharam, todos em `audit08/audit09/audit10/endurance07/phase14-stage142/recovery09` (runners de resistência), o mesmo conjunto de 36 falhas Windows pré-existentes; nenhum ficheiro 15.x ou `phase155` falha. Não corri a suite no commit-base para comparar linha a linha. A suite reescreve o ficheiro rastreado `15.2-life-cycle/smoke-40x4.json`; essa alteração não foi commitada e fica por reverter no checkout.
- **Não feito.** Navegador/UI: não aplicável. Sem 3 000 habitantes, sem hospital, doenças ou combate.
- Vitest no Windows termina a corrida de escala com `Timeout calling "onTaskUpdate"` (bloqueio síncrono de ~190 s no worker), o mesmo aviso já descrito na 15.4; o teste passa e o código de saída do wrapper é 1.

## Reproduzir

```
npm run typecheck
npm test -- tests/phase155-care.test.ts
node node_modules/tsx/dist/cli.mjs tools/audit/phase155-care-run.ts --population 300 --days 15 --seed phase155-scale --resume-at-day 7 --summary <ficheiro>.json
# escala completa: criar artifacts/runs/phase15.5/scale-opt-in e `npm test -- tests/phase155-care-scale.test.ts --maxWorkers=1`
```
