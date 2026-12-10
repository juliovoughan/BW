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
- **Acesso:** público; residente = `citizen.homeId` + `building.residents` (jogador: `life.profiles[player].homeId`); trabalhador = `life.jobs[actor].workplaceId` ou `citizen.workplaceId` + `building.employees`. Sem novo modelo de identidade.
- **Resolvedor atómico existente:** comandos `space.pass`, `space.refuse`, `space.door`, `space.release` passam pelo `ExtensionDraft`/`StateResolver` como as outras extensões (cópia em escrita, `prepare`/`commit`). O recurso reclamado é `space:occupant:<ator>` ou `space:entrance:<id>`; a lotação é verificada contra o estado já com os commits anteriores do mesmo lote.
- **Recusa:** a proposta `space.pass` é rejeitada sem efeitos; o runtime regista então `space.refuse`, que o resolvedor só aceita se `evaluatePassage` devolver exatamente esse motivo. Nada mais muda: sem ocupação, sem movimento, sem reservas.
- **Sem ocupação fantasma:** no `commit` de qualquer proposta, o resolvedor verifica cada ator tocado que esteja dentro; se morreu (`death`), perdeu residência urbana (`residency`), iniciou viagem ou se afastou (`departure`), aplica `space.release` na mesma transação. `assertWorldIntegrity`/`validateSave` rejeitam ocupantes que violem estas condições e excesso de lotação.
- **Integração real:** NPCs — ao receber `world.changed` com `mobility.arrive`, o `SpaceEngine` pede a entrada pela porta exterior do edifício de destino da viagem; quem chega para trabalhar (`purpose: 'work'`) tenta depois a entrada interior para o espaço de trabalhadores. Jogador — `Simulation.passSpace(entranceId)` e `setSpaceDoor(entranceId, open)` (API/headless; sem UI).
- **Opt-in:** `Simulation.create({ workload: 'phase06'+…, spaces: true | opções })` ou `Simulation.fromSave(save, { spaces })`. Sem a opção, `world.spaces` não existe e nada muda; `phase04` continua o default e recusa `spaces` (sem mobilidade persistente). Saves que já têm espaços restauram-nos.

## Verificação executada (Windows 11, Node v24.21.0)

- `npm run typecheck`: sem erros.
- `tests/phase15-spaces.test.ts`: 11/11. Cobre default `phase04` sem espaços e restauro histórico byte-idêntico; ativação explícita num save existente sem mexer no resto do mundo; jogador recusado `absent` longe e admitido depois de `movePlayer` real até à porta; regras público/residente/trabalhador; porta fechada (recusa sem efeito, saída possível); lotação e libertação ao sair; dois pedidos para a última vaga com o mesmo vencedor em qualquer ordem; recusas e libertações forjadas rejeitadas pelo resolvedor; libertação por viagem NPC, morte e afastamento do jogador; ida e volta save/load com ocupação, save sem fantasmas após saída, saves com fantasma ou excesso rejeitados; 24 h com 40 NPCs admitidos por chegadas reais, integridade horária e restauro intermédio com snapshot idêntico ao contínuo.
- Suite completa (`npx vitest run`): 808 passaram, 36 falharam, 1 ignorado (o ensaio opt-in). As 36 falhas são todas runners de fases antigas que dependem do ambiente: `EPERM` em `fsync`/`symlink` de diretórios no Windows, Python ausente, e spawn de worker. Nenhuma toca mundos com espaços. **Não verificado:** comparação com a baseline na mesma máquina; o `git stash` necessário foi recusado pelo modo de permissões.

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
- Uma saída por viagem ou deslocação liberta o lugar diretamente (`departure`), sem atravessar portas interiores.
- O jogador não usa a fila deliberada para passar portas; a passagem é instantânea.
- Presença = 60 m da âncora do edifício na mesma região (as viagens NPC terminam na âncora; o jogador fica no passeio exterior).
