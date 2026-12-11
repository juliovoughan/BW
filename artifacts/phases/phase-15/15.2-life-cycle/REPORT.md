# Fase 15.2 — Ciclo de vida básico

Baseline `2cbf3a270c72a4ae6ae7f858bcd4beb65a92fdfb` (15.0 fechada), branch local `phase/15.2-life-cycle`, cópia descartável sem remotos. **Nada foi commitado nem publicado.** A 15.1 e a 15.3 não foram tocadas.

## Auditoria inicial (o que já existia)

- `Citizen` tem `age` (inteiro estático, nunca incrementado) e `bornAt`. `validateCitizen` exige **idade ≥ 18 para todo o cidadão**; `CitizenArchive` também. Emprego, autonomia, migração, objetos, narrativa e despensa verificam `age >= 18`.
- Não existe modelo de família/parentesco. O "agregado" é a casa: `Citizen.homeId` + `Building.residents` (a migração conjunta exige o mesmo `homeId`). A geração diz explicitamente que não inventa genealogia (colegas de casa só têm `relationships`).
- Capacidade habitacional = `residents + jogador + housingReservations ≤ capacity`, calculada em ~9 sítios (demografia, propriedade, `Draft.commit` quando há propriedade).
- Morte: `citizen.die` no `Draft` (arquivo, liberta casa/emprego). Entrada de adulto: `demography.admit` (imigrante com capital, viagem, emprego reservado) — **não reutilizada** para nascimento.
- Vários motores (`population`, `development`, `autonomy`, `society`) registam membros novos ao verem comandos `demography.*`; `population` e `development` ordenam IDs no construtor com "admissões no fim" para que a retoma reproduza a ordem de execução.

## Decisão central

Um menor **não é um `Citizen`**. Fica como registo dependente do agregado existente até à transição, que cria o `Citizen` com o mesmo ID persistente. Assim, todas as restrições de adulto (emprego, autonomia, migração, economia, narrativa, objetos) ficam intactas sem uma única exceção nova.

## O que foi implementado (opt-in)

Estado `world.lifeCycle` (v1), ausente por omissão. Ativação: `Simulation.create({ …, lifeCycle: true })` ou `Simulation.fromSave(save, { lifeCycle: true })` (exige phase04+: life v2, desenvolvimento, sociedade, autonomia). Sem a opção nada muda e saves antigos restauram byte-idênticos (testado).

| Elemento | Regra |
|---|---|
| Idade | `ageYears(bornAt, now) = ⌊(now−bornAt)·10 / 5 259 492⌋` (mesmo ano de 365,2425 dias da geração). Transição em `adultAt = bornAt + 9 467 086` min, primeiro minuto com 18 anos. |
| Nascimento | Sem fertilidade autónoma: `lifecycle.schedule-birth` explícito (1–2 progenitores adultos vivos e residentes na casa, data futura, um nascimento pendente por progenitor). **Reserva já um lugar real** na casa. No minuto devido, `lifecycle.birth` cria o dependente (`npc-born-<12 dígitos>`); se nenhum adulto do agregado puder assumir, o nascimento é cancelado com causa explícita e contado. `lifecycle.cancel-birth` liberta o lugar. |
| Dependência | `parentIds` (facto imutável) e `guardianIds` (responsabilidade: adultos vivos, urbanos, co-residentes; validado no carregamento). Sem dinheiro, conta, inventário, posição ou rotina. |
| Cenário | `lifecycle.seed-dependent` (fixture): menor já existente numa casa com adulto e vaga. `seedLifeCycleScenario` coloca famílias perto de nascimento/transição só onde há capacidade, e reporta a falta. |
| Transição | `lifecycle.adult` no minuto devido: cria `Citizen` (18 anos, mesmo ID/nome/`bornAt`, casa, sem emprego, conta com 0 — nada cunhado), componentes adultos via o bootstrap existente `admissionComponents` (perfil, desenvolvimento, sociedade, autonomia), relações simétricas com responsáveis/progenitores vivos, entra em `residents` (o lugar converte-se, não duplica). A partir daí as regras de adulto aplicam-se normalmente. |
| Morte/arquivo | Reutiliza `citizen.die`. Na mesma transação, o resolvedor aplica `lifecycle.guardian-lost`: remove o responsável, passa a responsabilidade ao adulto co-residente seguinte (por ID) ou marca o menor `unattended` (contado, registado, nunca silencioso). A nota fica em `archive.pendingConsequences`. |
| Responsabilidade | Um responsável vivo não pode sair da casa (migração, mudança, perda de residência): a proposta inteira é rejeitada, sem tarifa nem efeitos parciais. |
| Capacidade | `lifeCycleHousing` (dependentes + nascimentos pendentes) soma-se em `availableHousingCapacity`, `propertyOccupancy`, no controlo de capacidade do `Draft.commit` (agora também ativo quando há ciclo de vida) e na auditoria. Vale 0 com a funcionalidade desligada. |
| Atomicidade/replay | Todos os comandos passam pelo `ExtensionDraft`/`StateResolver` (cópia em escrita, `prepare`/`commit`). Repetir `lifecycle.birth`/`lifecycle.adult` é rejeitado sem efeitos. Uma única tarefa persistida `lifecycle:due` (prioridade 1000, corre primeiro no seu minuto); cada item é uma proposta própria; uma recusa inesperada lança erro (não é ignorada). |
| Retoma determinística | `memberOrder` ordena membros tardios por minuto e revisão da proposta, com desempate por ID dentro da mesma proposta. Registos antigos sem revisão conservam a ordem histórica. Os 4 motores reagem a `lifecycle.adult` como a `demography.*` (`changesUrbanMembership`). |
| Corrupção | `assertLifeCycleIntegrity` (em `assertWorldIntegrity`/`validateSave`): sequências, recibos nascimento↔dependente, idade/`adultAt`, responsáveis elegíveis, estatísticas derivadas, capacidade por casa. Saves adulterados são rejeitados, não reparados (testado). |

## Ficheiros

Novos: `packages/core/src/lifecycle/{model,selectors,validation,resolver,index}.ts`, `packages/simulation/src/lifecycle/index.ts`, `tests/phase15-lifecycle.test.ts`, `tests/phase15-lifecycle-bridge.test.ts` (adendo), `tests/phase15-lifecycle-criterion.test.ts`, `tools/audit/phase15-lifecycle-run.ts`, este relatório e `smoke-40x4.json`.
Alterados (78+/23−): `core/{model,index,validation,resolver,extension-draft}.ts`, `core/demography/selectors.ts` e `core/property/selectors.ts` (um termo cada), `simulation/{runtime,index}.ts`, `simulation/{population,development,autonomy,society}/engine.ts` (filtro de evento e ordenação).

## Verificação executada (Windows 11, nesta sessão)

- `npm.cmd run typecheck`: sem erros.
- `tests/phase15-lifecycle.test.ts`: **6/6**. Opt-in/default e restauro byte-idêntico; ativação num save existente sem mexer no resto; phase03 recusado. Nascimento: lugar reservado, dinheiro total igual, nascimento antecipado e repetido recusados sem efeito, menor não é cidadão, recusado por emprego e migração. Capacidade: casa cheia recusa mais menores, outro nascimento e `property.move`, sem alterar bytes; progenitor não residente recusado; cancelamento liberta. Transição: 17 anos a 30 min, 18 no minuto exato, conta 0 sem transações, sem emprego, relações simétricas, componentes adultos, replay recusado; **retoma a partir de antes e de exatamente no limite dá bytes canónicos idênticos ao contínuo e uma única transição**; o novo adulto corre rotinas. Morte: partida do responsável recusada sem tarifa; morte reatribui ao co-residente com nota no arquivo; `guardian-lost` forjado recusado; sem adultos → `unattended` contado. Corrupção: 5 adulterações rejeitadas.
- `tests/phase15-lifecycle-criterion.test.ts` — **smoke 40 × 4 dias (não é o critério)**: 1/1, ~5 s. Resultado em `smoke-40x4.json`: 3 transições (+1d5h, **exatamente no checkpoint do dia 3**, e 1 min depois), 1 nascimento (o 2.º não coube: falta reportada), 0 sinais de atraso/responsáveis inválidos, 4/4 restauros diários canónicos, retoma do dia 3 → dia 4 idêntica. Eventos: `dependent-seeded` 3, `birth-scheduled` 1, `born` 1, `adult` 3.
- Regressões: 13 ficheiros vizinhos (espaços 15.0 ×3, demografia, propriedade, mobilidade, imigração, canonical-save, life, action13-boundary, persistência, população) **116/116**; testes unitários de todos os pacotes + desenvolvimento/autonomia/persistência/economia/urbano/checkpoint **211/211** (28 ficheiros).
- `git diff --check` limpo.

## Adendo — ponte de nascimento confirmado (pedido de 11/12/2026, 07:28)

Contrato pequeno e agnóstico da origem para que um módulo externo futuro notifique um nascimento **já confirmado** no tempo lógico atual. A engine continua a não modelar nada antes do nascimento: concepção, gestação, relações, probabilidade, interações e UI ficam totalmente fora do core. Nenhum desses módulos é necessário para a 15.2 funcionar.

- **Porque não chegava o endpoint existente:** `lifecycle.schedule-birth` exige data futura e não tem chave de idempotência (os IDs `birth:<n>` são internos). Por isso uma reentrega após save/load criaria um segundo nascimento.
- **Mudança mínima, sem comando novo no core:** campo opcional `eventId` em `lifecycle.schedule-birth` e `ScheduledBirth.sourceEventId` (ausente em saves antigos e nascimentos agendados, que ficam iguais). Com `eventId`, `dueAt` tem de ser o minuto atual e o ID só pode ser consumido uma vez.
- **Tipo do contrato:** `ConfirmedBirthEvent { eventId (1–128 caracteres, estável e único por nascimento); parentIds (1–2 cidadãos adultos existentes, residentes no agregado, que ficam responsáveis); homeId (casa existente = agregado); name? }` em `core/lifecycle/model.ts`.
- **Entrada:** `sim.lifeCycle.confirmBirth(event)`. Faz **uma única proposta atómica** `[lifecycle.schedule-birth{eventId, dueAt: agora}, lifecycle.birth]` pelo mesmo resolvedor canónico: mesmas validações de responsáveis, identidade (`npc-born-…`), capacidade e recibos. Se o evento for inválido, nada fica (nem o ID consumido). Uma reentrega com os mesmos dados devolve `{ ok: true, duplicate: true, birthId, childId }` sem efeitos; o mesmo ID com outros dados é recusado. A validação de carregamento rejeita `eventId` duplicado e qualquer nascimento com `eventId` que não tenha nascido na mesma transação (um `schedule-birth` isolado com `eventId` é recusado como não atómico).
- **Como liga o adaptador futuro:** o módulo externo mantém o seu próprio estado. No momento do nascimento confirmado, no tempo lógico da simulação (dentro de um handler do scheduler ou entre avanços), chama `confirmBirth` com um `eventId` derivado do seu próprio registo persistente. Se o processo for repetido depois de um restauro, basta reenviar o mesmo `eventId`. A 15.2 não guarda nem lê nada desse módulo.
- **Limites:** só o minuto atual (sem datas passadas ou futuras); o jogador não pode ser progenitor; se um progenitor tiver um nascimento agendado pendente, a confirmação é recusada; a recusa por falta de capacidade não fica em espera (cabe ao adaptador decidir); sem fixture de conteúdo — os testes usam eventos sintéticos neutros (`external-birth:000N`).
- **Testes executados (`tests/phase15-lifecycle-bridge.test.ts`, 4/4):** o caminho canónico (um `world.changed` com `['lifecycle.schedule-birth','lifecycle.birth']`, nascido no minuto atual, lugar ocupado, responsáveis = progenitores, save válido); a reentrega antes e depois de save/load não duplica e não muda bytes; um `schedule-birth` forjado com o mesmo ID é recusado; o mesmo ID com outros dados é recusado; o restaurado e o contínuo continuam com bytes idênticos; 6 eventos inválidos (responsável fora da casa, casa inexistente, sem progenitores, jogador, ID vazio, ID longo) e o `schedule-birth` isolado com ID são recusados sem alterar bytes, e o ID continua utilizável; a casa cheia é recusada sem efeitos; sem ativação, nada muda e os saves antigos ficam iguais.
- **Após o adendo (executado):** `npm.cmd run typecheck` sem erros; ciclo de vida 6/6 + ponte 4/4 + smoke 1/1 (critério opt-in ignorado); regressões vizinhas (espaços 15.0 ×3, demografia, propriedade, imigração, canonical-save, persistência) 68/68; `git diff --check` limpo. A suíte completa e o 300 × 15 **não** foram executados.

## Critério da fase 300 × 15 — PLANEADO, NÃO EXECUTADO

O ambiente recusou o comando com variável de ambiente (`BW152_CRITERION=…`), tal como na 15.0; a recusa não foi contornada. Comando reprodutível:

```
BW152_CRITERION=300x15 BW152_SUMMARY=artifacts/phases/phase-15/15.2-life-cycle/criterion-300x15.json npx vitest run tests/phase15-lifecycle-criterion.test.ts
# ou: npx tsx tools/audit/phase15-lifecycle-run.ts --population 300 --days 15 --seed phase15-lifecycle-300 \
#       --summary artifacts/phases/phase-15/15.2-life-cycle/criterion-300x15.json [--out artifacts/runs/phase15.2/300-15d]
```

O runner: phase13, `lifeCycle: true`, avanços de 60 min não interrompíveis; 7 transições (+1d5h, **+3d exato**, +3d+1min, +5d15h, +8d, +11d1h, +14d10h) colocadas primeiro, depois 5 nascimentos (+2d, +3d10h, +6d+1min, +9d12h, +12d), só onde há capacidade (falta reportada). Por hora: sinais (`overdueTransitions`, `overdueBirths`, `invalidGuardians` têm de ser 0, senão aborta). Por dia: `assertWorldIntegrity`, SHA-256/bytes, restauro com comparação canónica. Retoma: o save do dia 3 corre em paralelo 24 h e é comparado com o contínuo no dia 4. Resumo: estatísticas, contagens de eventos, lista de transições (idade, saldo, emprego). **Risco conhecido:** a geração cria casas de 4 quase cheias; a 40 habitantes só havia 4 vagas. A 300 pode haver falta de lugares para os 12 itens — o resumo mostrará `shortfall`.

## Fronteiras explícitas (fica para depois)

Sem fertilidade autónoma, gravidez, escola, rotina/UI infantil, presença física ou posição de menores, mortalidade infantil, adoção/instituições, consumo de comida ou dinheiro por menores, mesada, herança, jogador como progenitor/responsável, migração de agregado com menores, envelhecimento anual de adultos existentes (`Citizen.age` continua estático; só a transição usa `bornAt`). Menor `unattended` fica assim até à transição (sem reatribuição automática posterior).

## Limitações

- Um agregado com responsável não pode emigrar nem mudar de casa (a proposta inteira é rejeitada, incluindo os outros adultos do mesmo grupo de partida). O motor de demografia já existente descarta propostas recusadas sem as registar, por isso esta recusa não aparece em contadores. Não há emigração familiar com menores.
- Relações criadas na transição são diretas (`Citizen.relationships`), sem contactos sociais novos — igual ao que a geração faz para colegas de casa.
- Saves anteriores à correção de coortes não guardam a ordem dos commits no mesmo minuto. Mantêm o desempate histórico (transição antes de admissão) para esses registos. Novas entradas em saves opt-in guardam a revisão; saves sem opt-in mantêm o formato anterior.
- Quando ligado, `housingPressure` passa a contar lugares de menores (intencional: ocupam casa), o que pode mudar decisões de construção nesses mundos.

## Acoplamento com a 15.1 (para validação cruzada posterior)

1. **Agregado = `homeId`/`residents`.** A 15.2 não cria modelo de família nem de despensa; usa a casa existente e IDs de cidadão. Se a 15.1 introduzir um registo de agregado/parentesco, `parentIds`/`guardianIds` devem ser mapeados para ele (e não duplicados).
2. **Capacidade.** Se a 15.1 adicionar ocupantes ou reservas, o novo termo tem de entrar em `householdPlacesUsed`/`lifeCycleHousing` e no controlo do `Draft.commit` (e vice-versa).
3. **Despensa/consumo.** Menores não comem nem gastam na 15.2. Quando a 15.1 tiver despensa partilhada do agregado, o consumo de dependentes deve entrar lá, não num segundo modelo.
4. **Pontos de contacto em ficheiros partilhados:** `core/resolver.ts` (`Draft.commit`), `core/extension-draft.ts`, `core/model.ts`, `demography/selectors.ts`, `property/selectors.ts`, e o filtro `changesUrbanMembership` nos motores de população, desenvolvimento, autonomia e sociedade. Conflitos de merge prováveis nesses pontos.
5. **Regra de saída do responsável.** Se a 15.1 mover agregados inteiros, terá de levar os dependentes (mudando `homeId` do registo) na mesma transação, ou a regra atual rejeita.

## Verificação independente de 300 × 15 (2026-12-11)

Após o adendo, TypeScript e 78 testes dirigidos em nove ficheiros passaram no Windows, incluindo os quatro do contrato de nascimento confirmado.

O cenário original ocupava as quatro vagas com transições e não exercitava nascimentos. Para o critério 300 × 15, só a montagem da fixture foi equilibrada: dois nascimentos e duas transições, sem aumentar a lotação nem mudar a mecânica. O teste exige colocações reais.

Resultado: **dois nascimentos e duas transições**, nenhum cancelamento ou sinal inválido, **15/15 recargas diárias byte a byte** e recarga do dia 3 seguida de avanço até ao dia 4 com o mesmo SHA-256. A verificação de idempotência do adaptador externo é um teste separado, não uma afirmação sobre este ensaio de escala.

Prova sanitizada: [criterion-300x15.json](criterion-300x15.json). Sem saves ou logs brutos. A suíte completa e o teste integrado com a 15.1 continuam fora deste ensaio.
