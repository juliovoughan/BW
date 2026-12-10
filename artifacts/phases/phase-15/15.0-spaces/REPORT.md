# Fase 15.0 — Espaços e acesso

Etapa autorizada na revisão. Baseline `b76750f51668f583150b5b924010aee234323b14`, branch local `phase/15.0-space-access`. A 15.1 não foi começada. A candidata 14.9 do Codex não foi copiada nem alterada.

## O que foi implementado

O modelo mínimo de espaços lógicos em dois edifícios existentes, sem interiores gráficos, editor, novos edifícios, agregados, economia ou mapas:

| Edifício (existente) | Espaço | Acesso | Lotação por omissão | Entradas |
|---|---|---|---|---|
| Primeira loja com mercado por ID (`Harbor General Store` nas cidades geradas) | `#floor` sala de vendas | público | 8 | `>door` exterior ↔ sala |
| idem | `#storeroom` armazém | trabalhador | 2 | `>storeroom` sala ↔ armazém |
| Casa da região da loja com mais residentes (desempate por ID) | `#living` habitação | residente | capacidade da casa | `>door` exterior ↔ habitação |

- **Fonte canónica única:** `WorldState.spaces.occupants[actorId] = spaceId`. Ausência = lado exterior. As contagens por espaço são derivadas (`SpaceEngine.occupancy()`); não há índice persistido.
- **Regra única:** `evaluatePassage` (core) decide por esta ordem: ator válido e residente urbano (`unknown`), presença física a ≤ 60 m da âncora do edifício e sem viagem ativa, do lado certo da entrada (`absent`), porta (`closed`), acesso (`access`), lotação (`capacity`). Sair para o exterior nunca é bloqueado (porta fechada só impede a entrada).
- **Acesso:** público; residente = `citizen.homeId` + `building.residents` (jogador: `life.profiles[player].homeId`); trabalhador = `life.jobs[actor].workplaceId` ou, em alternativa, `citizen.workplaceId` + `building.employees`. Sem novo modelo de identidade. Dentro do resolvedor, todas estas ligações são lidas do mesmo estado transacional da passagem (ver correções).
- **Resolvedor atómico existente:** comandos `space.pass`, `space.attempt`, `space.exit`, `space.door`, `space.release` passam pelo `ExtensionDraft`/`StateResolver` como as outras extensões (cópia em escrita, `prepare`/`commit`). O recurso reclamado é `space:occupant:<ator>` ou `space:entrance:<id>`; a lotação é verificada contra o estado já com os commits anteriores do mesmo lote.
- **Recusa:** `space.pass` é estrito: uma recusa rejeita a proposta inteira sem efeitos nem contagem. O runtime usa `space.attempt`, que tem de ser a única ação da sua proposta: o resolvedor admite/faz sair ou, nesse mesmo ponto de decisão, conta o motivo canónico uma vez e emite `space.refused` (só se a proposta for confirmada). Nada mais muda: sem ocupação, sem movimento, sem reservas. Já não existe comando de diagnóstico `space.refuse`.
- **Sem ocupação fantasma:** no `commit` de qualquer proposta, o resolvedor verifica cada ator tocado que esteja dentro; se morreu (`death`), perdeu residência urbana (`residency`), iniciou viagem ou se afastou (`departure`), aplica `space.release` na mesma transação. `assertWorldIntegrity`/`validateSave` rejeitam ocupantes que violem estas condições e excesso de lotação.
- **Integração real:** NPCs — ao receber `world.changed` com `mobility.arrive`, o `SpaceEngine` pede a entrada pela porta exterior do edifício de destino da viagem; quem chega para trabalhar (`purpose: 'work'`) tenta depois a entrada interior para o espaço de trabalhadores. Jogador — `Simulation.passSpace(entranceId)`, `exitSpace()` e `setSpaceDoor(entranceId, open)` (API/headless; sem UI).
- **Opt-in:** `Simulation.create({ workload: 'phase06'+…, spaces: true | opções })` ou `Simulation.fromSave(save, { spaces })`. Sem a opção, `world.spaces` não existe e nada muda; `phase04` continua o default e recusa `spaces` (sem mobilidade persistente). Saves que já têm espaços restauram-nos.

## Verificação executada (Windows 11, Node v24.21.0)

- `npm run typecheck`: sem erros.
- `tests/phase15-spaces.test.ts`: 11/11. Cobre default `phase04` sem espaços e restauro histórico byte-idêntico; ativação explícita num save existente sem mexer no resto do mundo; jogador recusado `absent` longe e admitido depois de `movePlayer` real até à porta; regras público/residente/trabalhador; porta fechada (recusa sem efeito, saída possível); lotação e libertação ao sair; dois pedidos para a última vaga com o mesmo vencedor em qualquer ordem; recusas e libertações forjadas rejeitadas pelo resolvedor; libertação por viagem NPC, morte e afastamento do jogador; ida e volta save/load com ocupação, save sem fantasmas após saída, saves com fantasma ou excesso rejeitados; 24 h com 40 NPCs admitidos por chegadas reais, integridade horária e restauro intermédio com snapshot idêntico ao contínuo.
- Suite completa (`npx vitest run`): 808 passaram, 36 falharam, 1 ignorado (o ensaio opt-in). As 36 falhas são todas runners de fases antigas que dependem do ambiente: `EPERM` em `fsync`/`symlink` de diretórios no Windows, Python ausente, e spawn de worker. Nenhuma toca mundos com espaços. **Não verificado:** comparação com a baseline na mesma máquina; o `git stash` necessário foi recusado pelo modo de permissões.

## Correções da revisão (sobre a candidata `a2a5953`)

Três constatações da revisão do Codex, cada uma reproduzida primeiro por um teste dirigido em `tests/phase15-spaces-review.test.ts` (12 testes). Dos 10 iniciais, 9 falharam na candidata original; o que passou cobre recusas comuns, que já estavam certas. Os 2 testes acrescentados (pedido dentro de um listener; recibos por proposta) falharam na primeira versão da correção 3.

1. **Acesso de trabalhador atómico.** `hasSpaceAccess` recebia o mundo confirmado, e por isso `job.assign` seguido de `space.pass` na mesma proposta era avaliado com o contrato antigo. Agora lê, através do `SpaceReader`, o contrato (`LifeDraft`), o cidadão (`workplaceId`), o edifício (`employees`/`residents`) e a casa do jogador (property, se preparada na mesma transação) já preparados na transação. Revogar/transferir e depois passar é recusado (`access`) e a proposta inteira é revertida, sem alteração parcial. Atribuir e depois passar é aceite. A ordem conta: passar e só depois revogar continua aceite, coerente com o limite deliberado abaixo (o acesso verifica-se na admissão).
2. **Saída de salas interiores.** Há um comando explícito, `space.exit` (`SpaceEngine.exit(ator)`, `Simulation.exitSpace()`), só para quem está dentro (vivo, residente urbano, junto ao edifício). Qualquer outro é recusado com `absent`/`unknown`, sem efeito. O percurso é determinístico: pesquisa em largura pelas entradas do mesmo edifício (cada uma usável nos dois sentidos), vizinhos por ordem de ID, até uma entrada exterior. Fica o percurso mais curto, com a sequência de IDs lexicograficamente primeira (ex.: armazém → `>storeroom`, `>door`). O percurso é atravessado numa única transição para o exterior. Nenhum espaço intermédio fica ocupado, nem por um instante, e portas fechadas ou salas cheias pelo caminho não retêm ninguém. Só se conta `exits`. Não há realojamento implícito: `space.pass` mantém as regras normais nos dois sentidos (porta interior fechada → `closed`, sala cheia → `capacity`) e a saída direta pela porta exterior não mudou. O layout passa a exigir que todo o espaço tenha percurso de saída (`validateSave` rejeita o contrário).
3. **Métrica de recusa.** Antes, o runtime reavaliava as recusas depois do lote. Se A era recusado por lotação e B saía mais tarde no mesmo lote, a recusa de A deixava de ser contada. Agora cada pedido é um `space.attempt` isolado: a recusa é contada no ponto de decisão e o motivo devolvido vem do recibo por proposta em `Resolution.spaceRefusals[proposalId]`, preenchido só depois do commit. O evento `space.refused` continua a ser apenas uma notificação pós-commit. Numa primeira versão desta correção, o motivo era lido desse evento. A verificação independente mostrou que, dentro de um listener de `world.changed` (o caso das chegadas `mobility.arrive`), o `EventBus` adia os emits aninhados, e por isso o pedido devolvia `ok: true` sem admissão. Agora há um teste dirigido com um listener real; a semântica do `EventBus` não mudou. A ordem determinística (prioridade, ID) e o resultado das passagens não mudaram. Um `space.refuse` forjado é rejeitado como comando desconhecido. Um `space.attempt` junto com outros efeitos é rejeitado (`standalone`). Um `space.pass` recusado numa proposta revertida não mexe nos contadores.

Verificação (Windows 11, nesta sessão): `npm run typecheck` sem erros; `git diff --check` limpo. `npx vitest run` de `phase15-spaces`, `phase15-spaces-review`, `mobility06`, `action13-boundary`, `property06`, `demography05`: 6/6 ficheiros, 59/59 testes. O ensaio de escala opt-in não foi executado. O default `phase04` sem espaços e o restauro byte-idêntico continuam cobertos em `phase15-spaces.test.ts`; o restauro sem fantasmas depois de `exit`, nos testes de revisão. **Não executado:** suite completa, matriz de escala longa e o ensaio curto de 300 habitantes × 15 dias (verificação independente prevista).

## Ensaio de escala — PLANO, NÃO EXECUTADO

O runner `tools/audit/phase15-spaces-run.ts` e o teste opt-in `tests/phase15-spaces-scale.test.ts` estão prontos, mas a sessão recusou tanto `npx tsx …` como `BW15_SCALE=… npx vitest run …`. Não há números de escala, tempos, checkpoint nem contagens de admissão/recusa a 3.000 habitantes. As permissões não foram relaxadas nem contornadas.

Configuração planeada: seed `phase06-endurance-v1`, `workload: 'phase13'`, `spaces: true` (layout por omissão), 3.000 habitantes, 7 dias (168 avanços não interrompíveis de 60 min). Alternativa: 300 habitantes durante 15 dias. Comando:

```
BW15_SCALE=3000x7 npx vitest run tests/phase15-spaces-scale.test.ts      # ou 300x15
# ou: npx tsx tools/audit/phase15-spaces-run.ts --population 3000 --days 7 --seed phase06-endurance-v1 \
#       --out artifacts/runs/phase15.0/3000-7d --summary artifacts/phases/phase-15/15.0-spaces/scale-run-3000-7d.json
```

O runner regista por hora a ocupação por espaço, os contadores canónicos (admissões, saídas, recusas por motivo, libertações por motivo) e os fantasmas (têm de ser 0). Por dia guarda a integridade, o SHA-256 e os bytes do checkpoint (`artifacts/runs/…`, ignorado pelo git) e o RSS. `BW15_RESUME=1`/`--resume` retoma a partir do último checkpoint diário. No fim, restaura o checkpoint, verifica a integridade e confirma bytes canónicos idênticos. Só o resumo JSON sanitizado é para versionar.

## Limites deliberados

- Espaços não condicionam ainda compras, trabalho ou refeições: um NPC recusado continua a sua rotina no exterior; não há nova tentativa automática nem fila de espera.
- Mudanças de residência/emprego de quem já está dentro não o expulsam; o acesso é verificado na admissão.
- Uma saída por viagem ou deslocação liberta o lugar diretamente (`departure`), sem atravessar portas interiores. Os NPCs não usam `space.exit`; para eles só existe esta libertação.
- O jogador não usa a fila deliberada para passar portas; a passagem é instantânea.
- Presença = 60 m da âncora do edifício na mesma região (as viagens NPC terminam na âncora; o jogador fica no passeio exterior).
