# 15.4 · Serviços (motor headless)

> **Atenção: evidência anterior à correção.** Tudo abaixo da secção "Correção da revisão (versão corrigida)" descreve a implementação **original** (`e06432b`, sobre a base 15.3 isolada, sem 15.1/15.2) e não a versão corrigida. Em particular, `scale-run-300-15d.json` e `scale-run-300-15d-continuous.json` (hash `90bd47a4…`) foram produzidos por essa implementação anterior e **não** provam a versão corrigida. As provas da versão corrigida estão nos ficheiros `scale-run-300-15d-fixed-*.json` descritos na secção seguinte.

## Correção da revisão (versão corrigida)

Branch `fix/15.4-services-claude-2026-12-11`, sobre a base combinada 15.1–15.3 `0360a6e`. Serviços continuam **opt-in** (`services: true`, exige spaces); household, life cycle e organizations mantêm a sua inicialização/restauro próprios (`households`, `lifeCycle`, `organizations`), e o restauro aceita todas as opções em conjunto. Quatro regressões reproduzidas por Astra + GB (`tests/phase154-review-regressions.test.ts`) foram corrigidas:

1. **P1 porta + reserva na mesma proposta.** O `ServiceDraft` lê agora a vista projetada dos espaços (`ExtensionDraft.spaceState()`, estado de portas e ocupantes já preparado nesta proposta) em vez das portas confirmadas. Fechar a porta e reservar na mesma proposta é rejeitado inteira (sem porta fechada, sem reserva); reabrir e reservar na mesma proposta é aceite.
2. **P1 sala cheia com reserva futura.** Quem está dentro conta sempre como lugar para uma janela que inclui o agora; só deixa de contar em duplicado quem já tem lugar por uma reserva do **mesmo espaço cuja janela se sobrepõe** à janela pedida. Uma reserva futura que não se sobrepõe já não esconde o ocupante presente, e continua válida.
3. **P1 sair e voltar durante o serviço.** No fim de cada proposta (`reconcileServices`, como `reconcileSpaces`) um serviço **ativo** cujo cliente (saiu do espaço, morreu, perdeu residência/viagem) ou trabalhador (saiu do edifício, morreu, perdeu emprego/residência) deixou de estar presente é cancelado como `interrupted`, sem cobrança, na mesma transação. O estado é parte da reserva, por isso sobrevive a reload e voltar depois não o ressuscita. Reservas ainda não iniciadas não são canceladas (são validadas ao iniciar).
4. **P2 atividade após cancelar.** O `service.start` regista na reserva (`held`) exactamente o que escreveu em cada participante (atividade idle ou extensão de `working`, e a decisão parqueada). `service.cancel` desfaz só isso e só se o participante ainda estiver nesse mesmo estado (mesmo tipo, início e fim): uma atividade nova ou de outro serviço não é tocada; um trabalhador `working` só estendido volta ao fim de turno original. A lógica foi movida do motor para o draft, por isso start/cancel/interrupção são atómicos e simétricos, sem dupla cobrança.

Ficheiros de evidência: os `scale-run-300-15d*.json` sem `fixed` são da implementação anterior. Os `scale-run-300-15d-fixed-*.json` (padrão spaces+services) e `scale-run-300-15d-fixed-combined-*.json` (spaces+services+households+lifeCycle+organizations, opção `combined` do runner) são da versão corrigida.

### Prova da versão corrigida (Windows, `npm test -- tests/phase154-services-scale.test.ts --maxWorkers=1`, lista de 4 execuções no ficheiro de opt-in)

300 habitantes × 15 dias, seed `phase154-scale`, `phase13`, cada configuração em modo contínuo e retomado (restauro em processo após o dia 7):

| Configuração | Hash do mundo (contínuo = retomado) | Reservas | Concluídas | Canceladas | Cobrado |
| --- | --- | --- | --- | --- | --- |
| spaces + services | `9eb6d949…d05e` | 242 | 236 | 6 | 188 800 (236 × 800) |
| + households + lifeCycle + organizations | `5e91740e…2c41` | 242 | 236 | 6 | 188 800 |

Em ambas: 360 h completas, uma única entrada `Service: <id>` por reserva concluída, nenhuma cobrança em reservas não concluídas, restore canónico byte a byte. O hash difere do da implementação anterior (`90bd47a4…`) porque o comportamento mudou (6 cancelamentos `interrupted` em vez de 4, por exemplo); isso é esperado e não é comparável. O código de saída 1 do Vitest vem do mesmo aviso de invólucro `Timeout calling "onTaskUpdate"` já descrito abaixo; os 4 testes passaram.

Testes: `tests/phase154-review-regressions.test.ts` (4/4) e `tests/phase154-fix-invariants.test.ts` (11 invariantes adicionais: atomicidade e controle inverso da porta, contagem única de ocupante, reserva futura preservada, interrupção por saída do cliente/prestador com reload e retorno, reserva futura não cancelada, atividade alheia preservada, extensão de turno restaurada, rollback).

## Implementação original (evidência anterior à correção)

Base `28d7b1ee77a9945d3fe20aa9944a0b4408de2546` (15.3 aprovada isoladamente, inclui 15.0). **Não contém 15.1/15.2** e nada delas foi implementado ou misturado. Cópia descartável, ramo `review/15.4-services-claude-2026-12-11`; nada foi publicado, nem aberto como PR. Estado **para revisão**.

## Contrato

Opt-in: `Simulation.create({ spaces: true, services: true })` ou `Simulation.fromSave(save, { services: true })`. Exige 15.0 (spaces) e recusa com erro explícito sem ela. Sem a opção, `world.services` não existe e o save fica byte a byte igual (testado para um save legado e para um save com spaces e sem serviços). `services: { spaceId, priceCents, durationMinutes, graceMinutes }` ajusta a definição.

`world.services = { version: 1, definitions, bookings, stats }`. Uma reserva (`ServiceBooking`) é o único registo canónico: guarda cliente, trabalhador, espaço, preço e duração congelados, `scheduledAt`, `startBy`, estado (`booked → active → completed | cancelled`), `startedAt/endsAt/endedAt`, `chargedCents` e, se cancelada, o motivo.

Comandos (resolvedor atómico, `packages/core/src/services/`): `service.book`, `service.start`, `service.complete`, `service.cancel`. API headless: `Simulation.bookService / startService / cancelService`.

### Condições (todas reavaliadas no resolvedor, não só no pré-teste)

| Momento | Exige |
| --- | --- |
| Reservar | Serviço e espaço existentes; espaço alcançável por entradas **abertas**; cliente vivo, residente urbano, com acesso ao espaço (regra 15.0) e saldo ≥ preço; trabalhador empregado nesse edifício, vivo, residente; sem sobreposição de janela para o trabalhador ou o cliente; lugar livre (reservas sobrepostas + ocupantes presentes não reservados < capacidade). Se for para já, o trabalhador tem de estar realmente disponível (ver abaixo). |
| Iniciar | `scheduledAt ≤ agora ≤ startBy`; cliente **dentro** do espaço e não em viagem; saldo ≥ preço; trabalhador no edifício, sem viagem, sem ação de objeto ativa, atividade `idle`/`working`; sem conflito na janela real `[agora, agora+duração)`. |
| Concluir | Tempo lógico ≥ `endsAt` (nunca antes); cliente ainda no espaço; trabalhador ainda disponível; transferência bem-sucedida. |
| Cancelar | Reserva aberta. `no-show` só após `startBy`; `funds` só se o saldo não cobrir. |

### Quem paga e quem recebe

- **Paga:** a conta do cliente (`citizen.accountId` ou `player.accountId`).
- **Recebe:** a conta do edifício do serviço (`building.accountId`), a mesma conta que o motor de objetos já usa como beneficiário.
- **O trabalhador não é pago pelo serviço.** O salário continua a ser o do contrato de emprego existente; não há pagamento duplo nem nova conta.
- Uma única transação `Service: <bookingId>` com o preço total, criada **no mesmo draft** que marca a reserva como `completed`. Se qualquer parte falhar, nada fica aplicado.

### Exatamente uma vez

- Estado terminal é irreversível: `service.complete`/`start`/`cancel` sobre uma reserva terminal é rejeitado; uma proposta mista com outro comando inválido é revertida inteira.
- A tarefa do scheduler (`service:<id>`) é derivada: reconstruída no restore a partir da reserva aberta, intacta se já existe (preserva bytes e sequência), e uma tarefa reentregue sobre reserva terminal não faz nada.
- Cancelar, falhar por `no-show`, `funds` ou `interrupted` (morte, saída do cliente/trabalhador) **nunca** cobra e liberta trabalhador, lugar e (para citadinos parqueados) a decisão seguinte.
- Integridade (`assertServiceIntegrity`): contagens batem (`booked = completed + cancelled + abertas`), concluída ⇒ `chargedCents == priceCents`, qualquer outra ⇒ 0, sem sobreposição entre reservas abertas.

### Prova

Uma definição `atendimento` sobre um espaço público já existente: a clínica, se houver um edifício `clinic` com espaço; caso contrário, a sala de vendas da primeira loja. **As cidades geradas não têm clínica**, por isso o caso por omissão (e o ensaio de escala) usa a sala de vendas; o caso clínico é coberto em teste ao reclassificar um edifício num save. Não há saúde clínica (15.5).

## Alterações fora do módulo novo (para minimizar conflitos)

`core/model.ts` (+campo e união de comandos), `core/validation.ts` (+1 chamada), `core/resolver.ts` (+draft, +ramo `service.`, +prepare/commit/recursos, ~23 linhas, mesmo padrão das organizações), `core/index.ts`, `simulation/runtime.ts` (opções, motor, 3 métodos), `simulation/index.ts`. Sem mudar spaces, mobilidade, economia ou organizações.

## Verificação (Windows 11, Node 24.21.0, Vitest 3.2.7, `npm.cmd`, no máximo 2 workers)

- `npm.cmd run typecheck`: limpo na versão final.
- `npm.cmd test -- tests/phase154-services.test.ts tests/phase15-spaces.test.ts tests/phase153-organizations.test.ts`: 34/34. `tests/phase154-services.test.ts` sozinho: 15/15 (opt-in e saves legados byte a byte, ciclo completo na hora lógica, recusas por lugar inexistente/fechado/cheio/sem acesso e trabalhador ausente/ocupado/não empregado/já reservado, vaga contígua permitida, rivais no mesmo minuto, duração real, no-show, cancelamento antes e depois de iniciar, reload a meio do serviço, tarefa perdida e reconstruída, redelivery, reversão atómica, fundos insuficientes, morte, caso clínico).
- **Suíte completa** `npm.cmd test -- --maxWorkers=2`: 851 passaram, 36 falharam, 1 pulado (140 ficheiros, 10 com falhas, 292 s). **As 36 falhas são de ambiente neste PC**, todas fora de qualquer ficheiro tocado: `EPERM ... fsync` em `directory.sync()` (`phase07-endurance.ts`; `endurance07`, `audit08-*`, `audit09-runner`, `audit10-runner`, `phase14-stage142-runner`, `recovery09-historical`), `Python was not found` (`audit09-report`, `audit09-completion`), `EPERM` ao criar symlink (`audit09-report`) e `ERR_UNSUPPORTED_ESM_URL_SCHEME` num `--import` com caminho absoluto Windows (`endurance07`). **Não corri a mesma lista na base limpa**, por isso "pré-existentes" é inferência pela mensagem de erro, não comparação.
- Escala curta autorizada, `phase13`, 300 habitantes × 15 dias, `npm.cmd test -- tests/phase154-services-scale.test.ts --maxWorkers=1` (opt-in por ficheiro, ver o cabeçalho do teste), 118 s de avanço:
  - Serviço real: 240 reservas, 240 iniciadas, **236 concluídas, 4 canceladas** (todas `interrupted`: o cliente ou trabalhador saiu antes do fim, sem cobrança), 0 abertas e 0 tarefas pendentes no fim. `chargedCents = 188 800 = 236 × 800`.
  - Recusas sob carga (contadas pelo harness): 592 trabalhador fora do local, 370 trabalhador já reservado, 30 trabalhador ocupado; as admissões 15.0 do edifício registaram 881 recusas por capacidade (salas de vendas e armazém, não só do serviço).
  - Auditoria do livro-razão: 236 entradas `Service: <id>`, no máximo 1 por reserva, nenhuma numa reserva não concluída, soma igual a `stats.chargedCents`.
  - **Retomada**: restauração em processo a partir do save do dia 7 e execução contínua sem retomada terminam com o **mesmo hash do mundo** `90bd47a410eef24b5fda245b096c45f8da915b0bc0cd221f3cbb9f792ba49fc7`, mesmas estatísticas diárias e restore canónico byte a byte. Resumos: [scale-run-300-15d.json](scale-run-300-15d.json) (retomada) e [scale-run-300-15d-continuous.json](scale-run-300-15d-continuous.json).
  - O Vitest termina com o aviso `Timeout calling "onTaskUpdate"` e código 1, apesar de o teste passar: o corpo síncrono de ~2 min bloqueia o worker. É um efeito do invólucro, não de uma asserção; a harness de 15.0 tem o mesmo desenho.

## O que não foi verificado

- **Comparação com a base limpa** das 36 falhas de ambiente (acima).
- **3 000 habitantes**: fora do pedido neste PC.
- **Clínica real**: só coberta por teste com um edifício reclassificado; nenhuma cidade gerada tem `clinic`. O ensaio de escala usa a sala de vendas da loja `work-coast-0001`.
- **Fila de ações do NPC (phase13)**: o serviço parqueia cliente e trabalhador (`activity`/`nextDecisionAt`), mas o motor de população pode ainda antecipar uma decisão. A garantia é a revalidação na conclusão (sai sem cobrar, como `interrupted`), não o parqueamento. Integração com `ActionQueue` NPC ficou fora; os 4 cancelamentos do ensaio mostram que acontece em ~1,7 % dos serviços.
- **Efeitos de espaços no mesmo transação**: o draft lê as portas e o layout já comprometidos; só a ocupação é lida da vista em curso (`ExtensionDraft.spaceOccupant`). Uma proposta que abra uma porta e reserve no mesmo passo vê a porta antiga.
- **15.1/15.2**: não existem nesta base; a integração conjunta não foi tentada. O scheduler regista `service:<id>` em `completed` para sempre (como o motor de objetos); cresce uma entrada por reserva.
- Browser, UI e `npm run check` completo (build Vite, validate:content) não foram executados.

## Comandos pendentes ou reprodução

```
npm.cmd run typecheck
npm.cmd test -- tests/phase154-services.test.ts
# Ensaio 300 x 15: pôr "enabled": true em artifacts/runs/phase15.4/scale-opt-in.json (ficheiro ignorado pelo git; hoje está a false), depois:
npm.cmd test -- tests/phase154-services-scale.test.ts --maxWorkers=1
```

O agendamento `npm.cmd exec -- tsx ...` e as variáveis de ambiente em linha de comando foram recusadas pelo ambiente de execução e não foram contornadas; por isso o gatilho do ensaio é o ficheiro de opt-in.

## Reaplicação na base validada

Os ficheiros novos são autónomos (`core/src/services/`, `simulation/src/services/`, dois testes, uma harness e este relatório). Os pontos de contacto com ficheiros partilhados são as ~35 linhas listadas acima e o mesmo padrão do `OrganizationDraft`; a ordem de integração com 15.1/15.2 deve ser verificada em `resolver.ts` (ramo `service.` antes de `isExtensionCommand`) e em `validation.ts` (`assertServiceIntegrity` depois de `assertSpaceIntegrity`).

### Independent Windows verification

TypeScript and the 15 service tests plus the 8 organization tests all passed (23/23). The 10 failing files from the full Windows run were repeated on a clean checkout of the exact 15.3 base: the same 36 failures, with the same per-file counts, were reproduced. Scale receipts are synthetic summaries only: both 300 x 15 runs reached 360 hours and had the same world SHA-256, with 236 charges for 236 completions and no charges for four cancelled services.
