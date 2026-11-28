# Auditoria dos LODs cognitivos — Goal 14.0

Referência inspecionada: `e84bfdf` (HEAD no início desta leitura), 28 de novembro de 2026 UTC. Escopo: §§13–14 do prompt da Fase 14. Auditoria de fonte, testes existentes e uma sonda curta de criação/seleção; não foram alterados algoritmos, limites, prioridades ou workloads.

## Resultado

Os três cérebros estão **integrados e operacionais na PopulationEngine**, não são apenas interfaces. Há uma instância partilhada de `IndividualBrain`, `CollectiveFullBrain` e `CollectiveSimpleBrain`, e um campo canónico `Citizen.brain` por cidadão. A execução de cada decisão de rotina escolhe uma dessas três instâncias. Contudo, o nome «coletivo» significa sobretudo contexto reutilizado e despacho em coortes: não existe uma decisão única que substitua os estados dos membros. A adaptação de todos os planeadores e filas ao LOD ainda é parcial.

Fontes: `packages/simulation/src/population/engine.ts:70–82`, `:222–312`, `:748–754`; `packages/core/src/model.ts:32–36`.

## Seleção espacial real

| Aspeto | Implementação atual | Referência |
|---|---|---|
| Limites nominais | Individual até 600 m; coletivo completo até 2.000 m; coletivo simples além disso | `population/brains.ts:3–20` |
| Distância | `Math.hypot(citizen.x-player.x, citizen.y-player.y)` em coordenadas lógicas; não usa distância da estrada, câmara, zoom, `regionId` ou física de colisões | `population/brains.ts:12` |
| Histerese | 80 m por omissão. Individual mantém-se até 680 m; simples mantém-se a partir de 1.920 m; quem já está em batch só sai abaixo de 520 m ou acima de 2.080 m | `population/brains.ts:13–18` |
| Manual | `origin === 'manual'` força individual independentemente da distância | `population/brains.ts:11` |
| Promoção | `promotedUntil > now` força individual; uma interação narrativa bem-sucedida promove um procedural até pelo menos `now+60` | `population/brains.ts:11`; `runtime.ts:423–430` |
| Configuração | API `Simulation.create({brainDistances})` valida e persiste limites em `world.simulationConfig.brainDistances`; PopulationEngine recebe essa configuração. Não existe seletor de limites distinto por workload | `runtime.ts:44–48`, `:127`; `population/engine.ts:84–88` |
| Inicialização | O gerador classifica inicialmente com 600/2.000 e `chooseBrain` padrão. Limites personalizados são aplicados pela PopulationEngine durante processamento; o censo imediatamente após criar um mundo pode ainda refletir a seleção inicial padrão | `population/generation.ts:141–148`; `population/engine.ts:238–258` |

A histerese torna incorreto interpretar os intervalos nominais como classificação sem memória a cada instante. Na sonda executada, um ator anterior `individual` a 650 m permaneceu individual e a 681 m passou a batch; um ator anterior batch a 600 m permaneceu batch, a 519 m passou a individual; um anterior simple a 1.950 m permaneceu simple e a 1.919 m passou a batch. Nenhum limite foi modificado.

`phase03` não aceita `brainDistances` via `Simulation.create`: a API exige workload expandido para persistir essa opção (`runtime.ts:185–187`). A função pura `chooseBrain` aceita parâmetros explícitos, como exercitado pelo teste de profiling; isso não equivale a um override persistente para um save phase03.

## O que é coletivo e o que continua individual

### Coletivo/reutilizado

- Coortes determinísticas de até **128 IDs**, atribuídas por ordem de IDs/admissão, não por LOD ou atividade. A mesma coorte pode conter os três cérebros e várias regiões.
- Uma tarefa central `population.cohort` por coorte; payload com IDs, prioridade 30, `maxInterval:120`. O próximo despacho usa o menor instante relevante dos membros e é limitado a até 120 minutos adiante.
- Contexto regional preparado apenas quando algum cidadão precisa de decisão e reutilizado num `Map` durante a execução da coorte. Contém calendário, condições regionais e candidatos sociais limitados.
- Os motores cognitivos são partilhados; não há três objetos de IA por cidadão.

Fontes: `population/engine.ts:24–27`, `:89–118`, `:214–219`, `:222–275`, `:311–312`; `population/brains.ts:26–34`.

### Individual/canónico

Cada membro conserva identidade, necessidades, personalidade, saúde, objetivos, memórias, conhecimentos, relações, atividade, posição e próximos instantes. O loop verifica elegibilidade, evolui necessidades, calcula uma intenção e envia uma proposta individual ao resolvedor. Contadores agregados da coorte são aplicados depois. Não se copia nem substitui o cidadão ao trocar o campo `brain`.

O IndividualBrain calcula pontuações para opções usando personalidade, objetivos, memórias de perigo e contactos elegíveis. O CollectiveFullBrain usa uma sequência de regras por cidadão, preservando necessidades, emprego e busca de contacto. O CollectiveSimpleBrain omite a pesquisa de amigos e o scoring de memórias, mas mantém necessidades, emprego e rotina. Há também limiares diferentes de refeição e precisão temporal: individual 56/20 min; batch 73/50 min; simple 76/120 min, com antecipação de necessidades, fim de ação e precisão adicional para perigos. Estes não são timers independentes nem frequências fixas de toda a simulação.

Fontes: `population/brains.ts:66–128`; `population/engine.ts:315–354`, `:467`, `:784–835`.

## Filas e continuidade durante uma transição

| Camada | Representação e integração observada | Relação com o LOD |
|---|---|---|
| Rotina | `Citizen.activity`, `nextDecisionAt` e `lastUpdateAt`, com coorte no scheduler | A transição atualiza `brain` e, quando necessário, encurta o próximo instante; não recria atividade, memórias ou objetivos |
| Viagem física | `world.mobility.journeys[actorId]`, ETA e tarefa `mobility.person` | A PopulationEngine pode mudar o cérebro durante a viagem, mas não conclui a caminhada nem executa trabalho/refeição em duplicado; MobilityEngine mantém a posse da ação |
| Objeto em utilização | `world.life.activeActions[actorId]`, reserva e `endsAt` | O guard vem antes da seleção normal do cérebro: a troca por distância pode aguardar o fim da utilização. Preserva a ação, mas não garante mudança cognitiva imediata enquanto esse guard está ativo |
| Action Foundation (12/13) | `Citizen.actionQueue`, até oito intenções, dependências/estado canónicos; ActionEngine agenda 64 buckets derivados de hash do ID | Fila e execução partilhada funcionam para todos os tiers, mas não há capacidade, bucket ou política de despacho diferente por `brain` |
| Plano derivado (13) | `ActionPlanCache`, janelas previsíveis de trabalho por ator | Profundidade global 1–5, padrão 3; não é selecionada pelo LOD e não é a fila canónica |

Fontes: `population/engine.ts:235–255`, `:282–299`, `:352–357`, `:656–705`; `core/actions/model.ts:5–12`, `:74–78`; `simulation/actions/engine.ts:20–25`, `:58–89`, `:135–180`; `runtime.ts:137–148`.

A preservação de ações é visível no código, mas a cobertura não deve ser exagerada: existem testes gerais de transição de cérebro e testes de persistência de viagens/intenções. Nesta auditoria não foi executada uma matriz completa que atravesse todos os tiers com cada tipo de ação dos workloads12/13.

## Limite de abrangência do LOD

Não é correto concluir que um cidadão distante deixa de ter atividade social, objetivos ou recuperação. SocialEngine, AutonomyEngine, AdaptiveRecoveryEngine e ActionEngine continuam com estado por ator e os seus próprios agendamentos/coortes. Na AutonomyEngine, `brain` é usado para contar transições; não existe seleção de um planeador completo/reduzido por esse campo. No ARP não foi encontrada uma escolha de algoritmo por LOD. A execução física partilhada também não desaparece por distância. `actions/buy-food.ts` ainda usa o tier para um limiar alimentar; isso não constitui uma política abrangente de complexidade cognitiva das filas.

A renderização é independente: `apps/game/src/scene.ts:308–309` cria/atualiza personagens vivos no viewport, sem selecionar cérebro. Distância da câmara não atribui a propriedade de uma decisão.

**Classificação:** três algoritmos de rotina e seleção espacial IMPLEMENTADOS; contexto/coortes IMPLEMENTADOS; continuidade geral TESTADA anteriormente; integração de planeamento e fila heterogénea com complexidade por LOD PARCIAL. Isto é inventário para 14.6, não autorização para a implementar em 14.0.

## Testes e benchmarks localizados

- `population/population.test.ts:37–43`: geração determinística e presença dos três tiers.
- `population/population.test.ts:46–66`: manual, promoção temporária e fronteiras com histerese.
- `population/population.test.ts:69–90`: movimento do jogador acorda a coorte e conserva atividade, objetivos e memórias.
- `population/profiling.test.ts:7–32`: contadores por cérebro sem alterar save/RNG/scheduler; validação de limites explícitos.
- `tests/society.integration.test.ts:99–111`: preservação social/pessoal ao atravessar uma fronteira cognitiva.
- `tests/recovery09-integration.test.ts:142`: continuidade da recuperação em individual/batch/simple.
- `tests/action12-runtime.test.ts:492–535`: mesmo intent/journey através de save portátil/checkpoint e migração do legado11.
- `tests/action13-boundary.test.ts:19–80` e `tests/action13-cache.test.ts:117`: preparação/limpeza de cache não elimina ação/viagem ativa.
- `population/profile-run.ts` é um perfil headless por operação/tier no **workload phase03**. Não é benchmark do runtime padrão04 nem do experimental13.
- `tools/benchmark/phase13.ts:15–23` compara phase12 e profundidades1/3/5 em300atores/3dias/seeds; avalia cache/planeamento. Não isola o custo causal de trocar apenas o LOD mantendo o restante workload equivalente.

Os testes acima foram identificados na fonte. As execuções oficiais e totais do baseline 14.0 pertencem ao coordenador. A sonda desta auditoria não substitui a suíte ou benchmarks.
