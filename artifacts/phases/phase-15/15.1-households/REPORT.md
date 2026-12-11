# 15.1 · Vida em agregado

Base pública `2cbf3a270c72a4ae6ae7f858bcd4beb65a92fdfb`, árvore `74afdb07af785ddca1dc3ab504262246fc95e4dc`. Ramo local `phase/15.1-households`.

## Contrato

`Simulation.create({ households: true })` e `Simulation.fromSave(save, { households: true })` ativam `WorldState.households` num workload com propriedade e lotes alimentares (phase11 a phase13). A CLI aceita `--households` na criação e no restauro. O save mantém a opção quando já contém o estado v1. O default continua em `phase04`.

| Comando em `Simulation.household` | Regra |
| --- | --- |
| `household.create` | O residente sem filiação cria um agregado ancorado à sua casa atual. O ID é atribuído pelo contador existente do mundo e fica em `households.membership[actorId]`. |
| `household.invite` | Um membro residente emite um convite para um co-residente sem agregado. Um convite novo substitui o anterior desse convidado. |
| `household.join` | O convidado aceita explicitamente o ID, com o patrocinador ainda membro e residente. Aceitar consome o convite. Um fundador pode regressar ao próprio agregado se voltar a residir na casa. |
| `household.leave` | Remove a filiação e revoga os convites emitidos por esse membro. O stock comum fica ancorado à casa. |
| `household.store` | Doa alimento transportado no inventário pessoal ao stock comum, com o limite total de quatro unidades de stock comum por casa. |
| `household.withdraw` | Retira alimento do stock comum para o inventário pessoal do membro. A refeição posterior segue as ações de alimentação existentes. |

A residência de um NPC usa `Citizen.homeId` e `Building.residents`, a do jogador usa o perfil. A elegibilidade urbana segue demografia. A residência e o stock são validados no mesmo draft da ação. A mudança de casa, a partida demográfica e a morte retiram a filiação no mesmo commit. Viajar dentro da cidade conserva a filiação e bloqueia o acesso à despensa durante a viagem. O acesso exige um membro adulto, presença na região da casa, condições ambientais da despensa e ausência de ação de objeto em curso. O NPC usa o alcance de 4 m da despensa pessoal. O jogador usa a presença de 60 m junto à âncora da casa para chegar pelo passeio, como nos espaços lógicos.

O stock comum usa o inventário e os lotes existentes, sob `householdPantryId(householdId)`. Os compartimentos de todos os agregados ancorados à mesma casa contam para o limite, incluindo os de agregados sem membros. A titularidade mantém-se por agregado. Saves anteriores acima do limite abrem intactos; levantamentos e expiração libertam espaço e só se aceitam depósitos que caibam no limite. O resolvedor geral de stock recusa transferências diretas para ou a partir desse compartimento. A via autorizada preserva lotes, validade e expiração. Bens transportados, despensas individuais, dinheiro, propriedade e vínculos pessoais mantêm a titularidade anterior. Cada doação e levantamento é explícito. A mudança de residência reaproveita imóveis e arrendamento, enquanto a deslocação reaproveita mobilidade.

## Integração com 15.2

O ponto de leitura é `world.households?.membership[actorId]` seguido de `world.households.groups[id]`. Usar os IDs existentes do ator e da casa. Emitir comandos pelo resolvedor para combinar efeitos atómicos, como `household.invite` e `household.join`. A filiação não estabelece parentesco nem autoriza terceiros a aceder a bens pessoais. Partida, regresso e admissão continuam nos contratos de demografia. Um regresso à casa antiga exige nova adesão explícita.

A fase deixa a herança e a sucessão fora do contrato. Quando um agregado fica vazio, o registo e o stock mantêm-se na casa, sujeitos à expiração normal. Se o fundador morreu e já não há membros, o stock fica inacessível enquanto existir. A rotina autónoma mantém as despensas pessoais e não decide doações, convites ou refeições comuns. O motor permite a transferência explícita pela API, sem UI.

## Verificação

Linux x86_64, Node 24.22.3, npm 11.19.1, Vitest 3.2.7. Os testes novos exercitam a API real, chegada do jogador e consumo após levantamento, rejeição de terceiros, competição pelo último lote, viagem em curso, mudança e regresso, rollback integral, saída demográfica, morte, expiração e save/load. A CLI comparou os saves de phase04 e phase13 sem opt-in com o pin após 60 minutos. Ambos coincidiram byte a byte. Também testou ativação na criação e num save histórico, reload da opção persistida e rejeição no workload padrão.

```sh
npm run typecheck
npm test -- tests/phase151-households.test.ts tests/phase10-pantry.test.ts tests/phase11-lot-integrity.test.ts tests/property06.test.ts tests/demography05.test.ts tests/phase15-spaces.test.ts tests/phase15-spaces-review.test.ts tests/phase15-spaces-final.test.ts tests/runtime-memory06.test.ts
node --import tsx tools/audit/phase151-households.ts
```

O ensaio dirigido usa 300 habitantes, phase13, seed `phase151-households`, 15 dias e recuperação padrão. A sequência de filiação, separação e levantamento do stock comum ocorreu junto à chegada real à casa, com uma recarga enquanto ainda havia pão no agregado. A corrida prosseguiu até ao dia 15, com integridade diária e recargas canónicas no dia 7 e no fim. A [prova](evidence.json) regista a contagem, hashes e resultados do headless. A suíte completa, as escalas maiores, a UI e a integração com 15.2 ficaram fora desta execução.
