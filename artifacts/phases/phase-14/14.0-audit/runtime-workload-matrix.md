# Runtime e matriz de workloads — Goal 14.0

Referência inspecionada: `e84bfdf`, 28 de novembro de 2026 UTC. Escopo: §14 do prompt da Fase14. Não houve promoção do padrão, migração de mundos reais ou alteração funcional. O quadro refere-se ao código **atual** com os seus feature gates, não a binários históricos congelados.

## Conclusão principal

`DEFAULT_SIMULATION_WORKLOAD = 'phase04'` (`packages/simulation/src/runtime.ts:42`). Abertura e criação pelo protótipo, CLI headless sem `--workload` e API `Simulation.create()` continuam nesse runtime. **Phase12 e phase13 são opt-in.** O facto de o repositório estar na Fase13 não promove automaticamente a UI ou a API.

Carregar um save segue outra regra: por omissão, usa o workload persistido; um save sem `simulationConfig` é tratado como phase03. O padrão de criação phase04 não é usado para promover saves antigos. A promoção de um runtime principal continua uma decisão reservada à etapa14.8.

## Percursos de entrada e restauração

| Percurso | Seleção real | Resultado/limites | Fonte |
|---|---|---|---|
| Abrir o protótipo | `createSimulation({seed,population})` sem workload | Novo phase04; URL lê seed/population/profile, sem seletor de workload | `apps/game/src/main.ts:29–34` |
| Criar personagem/novo mundo na UI | Nova chamada sem workload, com seed/population/creation | Novo phase04, mesmo se a sessão anterior carregou um save moderno; não é downgrade de um save, é outro mundo | `main.ts:109–114` |
| Carregar/importar na UI | `Simulation.fromSave(snapshot)` | Preserva tag recente13/12/etc; não passa override de workload | `main.ts:96–106`, `:151` |
| CLI `npm run headless` sem workload | Passa `workload:undefined` à API | Novo phase04, seed padrão `blackwater-headless`, população100 | `apps/tools/src/headless.ts:9–33` |
| CLI headless com `--workload phase12`/`phase13` | Ambos aceites pelo parser e enviados à API | Ativa explicitamente os motores correspondentes; não há flags desta CLI para configurar profundidade de planeamento ou instanciar BCCS/CTS | `headless.ts:13`, `:30–33` |
| API `Simulation.create()` / `createSimulation()` | `options.workload ?? DEFAULT_SIMULATION_WORKLOAD` | Novo phase04; API aceita opções adicionais tipadas, incluindo brainDistances/causal/actionPlanCache/actionPlanningLimit | `runtime.ts:42–44`, `:178–201`, `:483` |
| Save recente, sem override | `target = options.workload ?? current` | Conserva o workload; reconstitui caches derivadas pelas opções/padrões atuais | `runtime.ts:203–241` |
| Save histórico sem tag | `current = simulationConfig?.workload ?? 'phase03'` | Compatibilidade phase03 e migrações estruturais necessárias; não ativa automaticamente sociedade/economia urbana/Actions | `runtime.ts:208–220` |
| Upgrade explícito por API/CLI | `fromSave(save,{workload:...})` | Rank crescente inicializa componentes em falta; rank inferior é recusado. Migração12/13 cria/reconcilia filas, sem simplesmente mudar um rótulo | `runtime.ts:209–234`; `simulation/actions/migration.ts` |
| Checkpoint | `store.load` → `restoreStored` → `restoreOwned` | Verifica dependências frias/mornas e reconstitui a mesma seleção de workload, sem clone mundial adicional | `runtime.ts:244–257` |
| Journal | Recuperação pela API `fromJournal` e restauração por `restoreStored` | Usa estado/scheduler/RNG confirmados e a mesma política de opções; journal não é uma cache descartável | `runtime.ts`, método `fromJournal`; `headless.ts:25–31` |

`fromSave` começa por clonar o input, e a restauração recusa uma redução de rank (`runtime.ts:203–215`). Saves com referências frias/mornas exigem o adaptador de armazenamento; `fromSave` não as trata como um save portátil autónomo sem dependências (`runtime.ts:207`).

## Matriz funcional por workload criado explicitamente

Legenda: **sim** = inicializado e integrado no runtime; **não** = não ativado por esse workload por omissão. «Base» inclui tempo/RNG/resolver/scheduler, população com três cérebros, ambiente/narrativa, LifeState, emprego, objetos e desenvolvimento. As regras comuns podem receber correções em commits posteriores; um nome histórico não substitui fixar commit/seed/configuração para reproduzir resultados antigos.

| Grupo funcional | 03 | 04/padrão | 05 | 06 | 09 | 10 | 11 | 12 | 13 |
|---|---|---|---|---|---|---|---|---|---|
| Base, três cérebros e estado persistente | sim | sim | sim | sim | sim | sim | sim | sim | sim |
| SocialEngine/Autonomy/ecologia/transporte exterior inicial | não | sim | sim | sim | sim | sim | sim | sim | sim |
| Economia urbana/demografia/abastecimento exterior económico | não | não | sim | sim | sim | sim | sim | sim | sim |
| Indústria, propriedade e MobilityEngine de viagens/carga | não | não | não | sim | sim | sim | sim | sim | sim |
| ARP ativado no estado por omissão | não | não | não | não | sim | sim | sim | sim | sim |
| Aprovisionamento alimentar preditivo | não | não | não | não | não | sim | sim | sim | sim |
| HouseholdBudgetPlanner/estratégias domésticas/perishability | não | não | não | não | não | não | sim | sim | sim |
| ActionEngine/fila canónica e execução partilhada | não | não | não | não | não | não | não | sim | sim |
| Plano derivado de janelas de trabalho/ActionPlanCache | não | não | não | não | não | não | não | não | sim |
| CTS criado por omissão | não | não | não | não | não | não | não | não | não |
| BCCS persistente Turn/World criado por omissão | não | não | não | não | não | não | não | não | não |

Fontes dos gates: `runtime.ts:45–59`, `:110–160`, `:178–201`; `core/household-food.ts:29–34`; `core/actions/model.ts:20–22`. O ARP tem objeto de serviço no runtime mesmo quando não está ativo; a linha indica `world.recovery.settings.enabled`, não apenas existência de `simulation.recovery`.

A sonda executada criou/disposou instâncias de dois cidadãos em cada workload, sem avançar o relógio, e confirmou todas as presenças/ausências acima. Não representa validação de cada mecânica por longos períodos. O padrão foi observado como phase04. Na criação13, `actions` e `actionPlans` existem e CTS não existe.

## Flags e diferenças que não devem ser misturadas

- `recovery:false` desliga a recuperação sem trocar o workload; `recovery:true` pode ativá-la num06 com infraestrutura urbana. Pedir recuperação ativada num mundo sem os pré-requisitos urbanos é recusado pelo construtor (`runtime.ts:102`). Não é equivalente a selecionar automaticamente09.
- `causal:{...}` é uma opção explícita da API para criar CTS/BCCS associado. A CLI headless geral e a UI não a passam. BCCS só existe quando o anfitrião fornece a respetiva implementação; `ActionPlanCache` de13 não é sinónimo automático das duas caches persistentes.
- Em12, `actionPlanningLimit` limita propostas de rotina e é persistido em `simulationConfig`. Em13, o mesmo nome de opção escolhe profundidade **1–5**, padrão3, do plano derivado. Não muda o limite canónico de oito intenções.
- A profundidade derivada13 não é persistida como `actionPlanningLimit` no save. Numa sonda, criar13 com profundidade1 e restaurar sem override resultou em profundidade3; restaurar com override1 resultou em1. O workload continuou13 nos dois casos. O estado canónico e as intenções não são a cache.
- `brainDistances` é configuração separada; todos os workloads usam o mesmo seletor de três cérebros. Não há distância alternativa escondida em13.

## Runtime principal, experiência, legado e benchmark

| Categoria | Exemplo atual | O que efetivamente significa |
|---|---|---|
| Principal de criação | UI, API sem workload, CLI headless geral | Phase04, apesar do código ter motores posteriores |
| Experimental opt-in | API/headless com phase12/phase13 | Seleção explícita da Action Foundation e, em13, do planeamento derivado |
| Workload histórico | phase03/04/05/06/09/10/11 | Gates funcionais preservados no código atual; não congelam automaticamente o algoritmo do respetivo commit histórico |
| Benchmark genérico | `tools/benchmark/run.ts` | Não passa workload; por isso usa phase04 atual |
| Perfil populacional histórico | `population/profile-run.ts` | Fixa phase03 e instrumentação por cérebro/operação |
| Endurance retomável07 | `phase07-endurance.ts:64–70` | Default phase06, não o default phase04 da API; lista explícita aceita03/04/05/06/09/10/11/12, mas não13 |
| Runner específico12 | `phase12-run.ts:6–13` | Extension default phase12, permite comparação11/12; não é o launcher genérico do protótipo |
| Matriz13 | `phase13.ts:15–23` | 300 atores, três dias, seeds definidos e variantes phase12/depth1/depth3/depth5; profundidade escolhida pelo driver, não pela UI |
| Compatibilidade de saves | `restoreOwned` e migrações | Preserva tag legada, permite upgrade explícito e recusa downgrade silencioso |

As opções de benchmark e os seus defaults não devem ser anunciados como comportamento de `npm run dev` ou `Simulation.create()` sem opções.

## Desvios/incompletudes para o inventário 14.0

1. **Visibilidade do produto versus motor experimental:** o protótipo cria phase04, portanto não demonstra automaticamente a Action Foundation13. É uma distinção confirmada, não autorização para promover13 nesta etapa.
2. **Parser do inspector desatualizado:** `apps/tools/src/inspect.ts:10` aceita explicitamente só03/04/05/06/09/10/11. `--workload phase12` e `phase13` são recusados, embora headless/API os aceitem. Carregar um save já etiquetado12/13 sem override pode seguir a tag pela API; o problema é a lista explícita do inspector.
3. **Runner geral não cobre13:** o runner07 rejeita `phase13`. A matriz específica13 existe, mas isto não deve ser confundido com suporte uniforme de todos os entrypoints a um endurance13 arbitrário.
4. **Configuração derivada não é a canónica:** profundidade/cache13 precisam de opções coerentes do anfitrião em novas sessões para repetir a configuração de desempenho. A ausência dessa opção não elimina filas guardadas; usa a política derivada padrão.

Estes pontos são para classificação e planeamento pelo coordenador. Não foram corrigidos nem iniciadas etapas posteriores.

## Evidências de teste localizadas

- `tests/action12-runtime.test.ts:492–535`: checkpoint/portátil conservam intent e viagem; upgrade11→12 preserva restrições e não paga duas vezes.
- `tests/action13-boundary.test.ts:19–80`: agenda canónica guardada enquanto plano especulativo é reconstruído; BUY ativo conserva abordagem/viagem através de reset de checkpoint.
- `tests/action13-cache.test.ts:117`: reabertura, cache apagada e reset durante a simulação.
- `tests/action13-planner.test.ts:72`: alteração de contrato invalida plano e ausência de contrato elegível não cria trabalho impossível.
- `tests/runtime-memory06.test.ts`: checkpoint, journal, arquivo quente/frio e orçamento de persistência.

A sonda curta desta auditoria também restaurou um save03 sem tag/configuração e confirmou que continuou sem ActionEngine; restaurou13 sem override e confirmou13 com profundidade3. Os testes localizados não foram apresentados como reexecutados aqui; os comandos e totais oficiais de baseline são registados pelo coordenador.
