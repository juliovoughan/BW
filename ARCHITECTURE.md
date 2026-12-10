# Arquitetura

Esta versão inclui os motores de [vida](docs/LIFE_ENGINE.md) e [desenvolvimento](docs/DEVELOPMENT_ENGINE.md): economia, emprego, objetos, criação/desafios e evolução dos personagens são executáveis independentes da apresentação. O estado opcional `life`, agora na versão 2, tem versão própria, preserva saves originais por migração e é atualizado pelo mesmo resolvedor atómico. Transações usam cópia apenas dos registos tocados, incluindo stocks, reservas, contratos, despesas e componentes de desenvolvimento.

No workload `phase12`, a fila de cada residente guarda as intenções e o scheduler marca quando avaliá-las. O executor partilha os contratos de compra, alimentação, aproximação e rotina com os produtores de intenções. Oferta observada e estado físico são lidos em fases distintas da ação. [Arquitetura de ações](artifacts/phases/phase-12/architecture.md) · [Percursos ainda fora da fila](artifacts/phases/phase-12/legacy-bypasses.md)

Em `phase13`, os horários de trabalho pertencem ao contrato persistente e as janelas preparadas são derivadas. A fila persistente representa a admissão da ação, as ligações necessárias para terminar e as suspensões observadas. O cache pode usar o Turn Cache existente através de um adaptador dedicado, sem I/O dentro dos turnos lógicos. [Fronteira canónica](artifacts/phases/phase-13/canonical-derived-map.md) · [Contrato do cache](artifacts/phases/phase-13/cache-schema.md)

## Responsabilidades

O estado e a lógica determinística de `core` não dependem de DOM, PixiJS nem `simulation`. O pacote mantém os modelos serializáveis, o RNG, os eventos, o resolvedor, o scheduler e a persistência; o adaptador IndexedDB usa APIs do navegador apenas quando chamado e pode ser importado em Node sem as executar. `simulation` compõe motores independentes através de `EngineContext`. `content` depende de `core` e Zod: schemas e ficheiros JSON descrevem condições e consequências, sem importar a interface. `apps/game` apresenta e controla a simulação; `apps/tools` executa a mesma lógica em Node.

A configuração usa um projeto TypeScript estrito com aliases `@blackwater/*` e um lockfile. As pastas têm limites lógicos de pacote, sem publicação npm nesta fase.

## Fluxo WEGO

1. A aplicação pede uma ação ou `Simulation.advance(minutos)`.
2. O scheduler visita os instantes necessários até ao alvo, sem ticks gráficos nem timers por cidadão.
3. `onTime` sincroniza o relógio do mundo antes de cada callback.
4. Um motor consulta o estado e produz propostas de comandos.
5. O resolvedor ordena as propostas por prioridade e ID, verifica conflitos e valida cada proposta inteira.
6. Uma transação copy-on-write aplica as alterações aceites; eventos só são emitidos depois do commit.
7. Dependências despertam tarefas; uma interrupção pode devolver o controlo antes do alvo.
8. A aplicação interpola os resultados sem modificar a lógica.

O relógio só avança por ações explícitas. Os estados ambientais são atualizados nos instantes agendados a partir do delta lógico decorrido; a suavidade dos modelos sazonais não implica integração contínua em tempo de parede.

Alterações iniciais na geração e a progressão do relógio são operações de construção/tempo do núcleo. As alterações dos motores após a criação passam pelo resolvedor. As referências aos cidadãos são relidas a cada decisão: um commit pode substituir um objeto individual, mas nunca recria a identidade devido à troca de cérebro.

## Scheduler adaptativo

Uma fila com heap binário ordena por tempo, prioridade descendente, sequência e ID. IDs substituíveis permitem cancelamento/reagendamento sem timers independentes. Cada tarefa contém `kind`, payload JSON, dependências, precisão máxima e custo estimado. Os handlers ficam fora do save e são registados novamente ao carregar.

Dependências significam que um ID concluiu pelo menos uma vez; não constituem uma barreira renovada a cada repetição. Uma dependência futura desloca a execução bloqueada, respeitando o limite máximo. Referências ausentes ou ciclos falham explicitamente. `wake(kind, at)` antecipa tarefas após eventos externos. Os limites por avanço e por instante impedem loops infinitos; a fila restante mantém-se recuperável.

Os motores escolhem o próximo instante com base no seu domínio: rotina/necessidade/atividade na população; tendência, risco e estabilidade no ambiente. O scheduler mede custos por tipo com `performance.now()`. Estes valores observacionais não influenciam decisões nem entram no save. O custo estimado está disponível como metadado; não há ainda otimização global automática por orçamento de CPU.

## Estado, conflitos e eventos

`WorldState` é a fonte de verdade: cidadãos, edifícios, regiões, itens únicos, contas, transações, arquivo, ocorrências e flags narrativas. Posições são únicas por entidade. IDs persistem no save. As propostas incluem fonte, prioridade e comandos tipados; conflitos de posição, proprietário, campos individuais e escolhas têm um vencedor determinístico. Propostas disjuntas podem ser aceites juntas. Transferências financeiras são serializadas e conservam o saldo total, sem permitir saldo negativo.

A atomicidade é por proposta. Chamadas separadas ao resolvedor são ordenadas pela execução do scheduler; não formam uma transação mundial única. Módulos que precisam de alterar o mesmo recurso simultaneamente devem enviar propostas na mesma resolução ou definir dependência/prioridade temporal explícita.

O EventBus faz entrega FIFO síncrona, deferindo emissões aninhadas até concluir os ouvintes atuais. Erros de ouvintes ficam em `bus.errors` e não desfazem commits. Testes de integração verificam que os motores não deixam erros nessa fila. Eventos climáticos despertam a população; deslocações do jogador atualizam a atribuição cognitiva.

## População e três cérebros

Um cidadão guarda todos os componentes, independentemente da origem e do cérebro. Três algoritmos partilhados processam coortes de até 128 cidadãos; não há três instâncias por cidadão. O nível individual pondera necessidades, personalidade, objetivos, memórias e vínculos; o batch reutiliza contexto regional e o simples concentra-se em rotina/necessidades distantes. Limiares de referência: 600 m e 2 km, com histerese de 80 m. NPCs manuais usam sempre o individual. `promotedUntil` permite forçar temporariamente esse nível por comando; iniciar uma conversa com um cidadão procedural promove-o durante 60 minutos lógicos.

Atividades têm início, fim e destino lógico. Trocar cérebro preserva atividade, objetivos e memórias. Salários são transferidos de contas de empregadores financiadas na geração; o protótipo não repõe fundos automaticamente. O arquivo de morte conserva identidade, profissão, biografia, relações e consequências pendentes. O registo individual fica inerte para preservar referências e património; compactação profunda é futura.

## Desenvolvimento dos personagens

`CharacterDevelopmentEngine` processa personalidade, reputação coletiva e competências sobre os mesmos componentes de jogador e NPCs. O núcleo define catálogo, tipos, validação, migração, seletores e comandos; a simulação aplica as regras de evolução. Antecedentes e marcos ficam separados das três categorias. A escolha livre da criação aceita apenas uma personalidade adicional.

Motores produtores registam evidências na mesma proposta que conclui a ação. A fila persistente tem sequência FIFO e recibos de deduplicação independentes do log textual. Um processador partilhado consome até 128 evidências por tarefa e aplica componentes, contadores e cursor atomicamente. Não varre todos os personagens a cada turno. Conclusões de objetos usam prioridade 60, desenvolvimento 50 e população 30. Evidências geradas numa decisão influenciam decisões posteriores, sem rever retroativamente a intenção já aplicada.

Personalidade muda por comportamento em dias distintos, com intensidade e remoção difícil; reputação pertence à comunidade e só muda por evidência qualificada, sem desvanecimento temporal. Competências acumulam prática, podem baixar de nível após desuso e preservam para sempre o nível 1 depois de aprendidas. Seletores de competências são puros; coortes de até 128 personagens agendam a próxima perda prevista. Mortos deixam a atualização ativa e são inspecionados no instante do óbito.

Os cérebros usam a personalidade efetiva, as competências e pequenos modificadores da reputação local. A reputação coletiva não escreve diretamente nas relações individuais. Os campos antigos `profile.traits`, `citizen.traits` e `citizen.skills` são projeções de compatibilidade; a fonte de verdade é `life.development`. Regras, APIs e limites completos estão em [docs/DEVELOPMENT_ENGINE.md](docs/DEVELOPMENT_ENGINE.md).

## Ambiente

Regiões correspondem aos chunks persistentes desta versão. Não existe ainda streaming de subchunks de terreno. Calendário UTC: minuto zero em 1 de setembro de 2026. As estações são derivadas do calendário; temperatura e duração do dia variam continuamente. Cada região possui stream própria de RNG, horizonte adaptativo e estado ecológico persistente.

Temperatura usa °C; vento m/s; precipitação mm/h; humidade, nuvens, solo, vegetação, fogo e inundação usam 0..1. `calendarAt().daylight` representa iluminação 0..1; nascer/pôr do sol usam horas solares. No workload legado, fauna é uma população agregada fracionária, sem animais individuais nem cérebros por distância; a extensão ecológica da Fase 04, descrita abaixo, assume as contagens de herbívoros/predadores. O fogo responde a condições secas/vento/chuva quando já existe no estado; não há ignição ou propagação entre regiões. O modelo é simplificado, sem validação meteorológica/ecológica científica. Os detalhes e unidades estão em [environment/README.md](packages/simulation/src/environment/README.md).

## Conteúdo e narrativa

JSON validado por Zod define eventos, condições, modificadores, escolhas, efeitos e textos pt/en. A seleção aplica elegibilidade, preferências, probabilidade e RNG próprio. As consequências tornam-se comandos do núcleo. Flags, cooldowns, escolhas e próximos acontecimentos persistem; lógica e textos estão separados.

`NarrativeEngine` aceita `pack`, `locale` e categorias permitidas/ocultas na construção. Estas opções não fazem parte de `WorldState` nem do save; o runtime atual utiliza o pack e as preferências padrão. Consentimento explícito pode ser registado por `setConsent()` e é novamente verificado ao concluir uma escolha íntima; o cenário não inclui conteúdo íntimo.

O validador cobre referências, escolhas sem efeito, localização, variáveis e casos estaticamente detetáveis de incompatibilidade/ciclos. Não prova alcançabilidade de todos os estados possíveis de uma simulação aberta.

## Persistência e determinismo

Um save inclui `formatVersion`, mundo, estados das streams de RNG e tarefas pendentes/completadas. Snapshot é uma cópia destacada; JSON e IndexedDB usam o mesmo formato. Cargas validam integridade, relógios, RNG e fila antes de retomar. O formato exterior continua na versão 1; a extensão `life` migra de 1 para 2, mantendo tempo, RNG, património e ações. IDs antigos desconhecidos são preservados sem efeitos em campos legados. Saves sem vida recebem bootstrap explícito no runtime. Versões desconhecidas ou uma extensão 2 incompleta são rejeitadas.

Evidências pendentes, recibos e cursores fazem parte do save. Reabrir um mundo retoma processamento e desuso sem recriar personagens ou conceder de novo consequências já recebidas. A fila de desenvolvimento não depende da retenção do log de apresentação. A compactação opcional da Fase 04 codifica os mesmos recibos de forma exata; histórico financeiro e narrativo continuam sem compactação geral.

Mesmo seed, save e sequência de comandos produzem o mesmo estado neste runtime. Custo de parede, frames, GPU e duração real das animações ficam fora da lógica. Algumas ordenações auxiliares da população/ambiente usam `localeCompare`; equivalência bit a bit entre runtimes com dados de internacionalização diferentes não foi certificada. Os testes comparam o save completo após replay e após retomada intermediária.

## Renderização e extensões

PixiJS mantém apenas a cena visual próxima. Sprites procedurais, pontos de ancoragem e projeção isométrica podem ser substituídos por arte definitiva. A ordenação gráfica é independente do nível cognitivo: NPCs distantes podem continuar a pensar sem sprite. Navegação do jogador valida colisões e usa busca em grelha quando necessário; NPCs distantes usam deslocações abstratas.

Os domínios ainda não implementados e os contratos propostos estão em [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). Web Workers, Capacitor e renderização de interiores são etapas posteriores, preservando a fronteira serializável.

## Extensões operacionais da Fase 04

O runtime compõe quatro extensões versionadas, descritas em [docs/PHASE04.md](docs/PHASE04.md): `SocialEngine`, `AutonomyEngine`, `EcologicalEngine` e `TransportEngine`. Cada uma reutiliza o mesmo `EngineContext`. `ExtensionDraft` cria os seus adaptadores transacionais apenas quando uma proposta os utiliza. Todas as validações e preparações terminam antes do commit; pagamentos, carga, contactos, conhecimento e planos podem participar na mesma proposta atómica.

```mermaid
flowchart LR
  Scheduler --> Population
  Scheduler --> Society
  Scheduler --> Autonomy
  Scheduler --> Ecology
  Scheduler --> Freight
  Society -->|fontes e contactos| Autonomy
  Autonomy -->|ações reais| ObjectsEmployment
  ObjectsEmployment -->|evidências| Development
  Freight -->|stock entregue| Economy
  Population & Society & Autonomy & Ecology & Freight & Development & Economy --> Resolver
  Resolver --> WorldState
  WorldState --> ReadOnlyInspector
```

A população mantém os três cérebros e coortes estáveis. O profiling é opt-in, fora do save, com custos por operação/cérebro/cidadão. Leitura interna de pequenos valores evita reconstruir cópias de reputação. No workload expandido, eventos transportam identidades/regiões afetadas para invalidar apenas coortes relevantes; o workload legado mantém o comportamento anterior para comparação de hashes.

O grafo social canónico é direcional. As relações antigas simétricas permanecem como compatibilidade, e as suas consequências alimentam também o grafo. Factos objetivos, informação recebida e crenças ocupam registos separados. Fontes, saltos e limites de transmissão fazem parte do estado persistente; índices espaciais e métricas de parede são derivados.

Objetivos conservam ações, cursor, pré-requisitos, utilidade, motivos e estado de suspensão. O planeador usa objetos/emprego/comércio existentes. Não há um objeto de IA por cérebro e cidadão, nem timers por plano. Ações em curso continuam sob o motor que as iniciou.

No workload expandido, veados/raposas têm contagens inteiras canónicas, e `Region.wildlife` projeta os seus totais. O modelo fracionário anterior continua disponível no workload da Fase 03; aves continuam agregadas no ambiente. Frete usa stock finito exterior, conta própria, carga persistente e tarefas de chegada/atraso. O abastecimento instantâneo anterior fica desativado nesse workload.

Novos mundos ativam a Fase 04. Cargas de saves antigos preservam o seu workload; `Simulation.fromSave(save, { workload: 'phase04' })` efetua a atualização explícita numa cópia. A configuração declarada não pode perder silenciosamente uma extensão. `snapshot({compact:true})` transforma apenas a representação dos recibos, mantendo os IDs exatos e tarefas pendentes.


## Economia e armazenamento da Fase 05

`economics` e `demography` são extensões versionadas do mesmo WorldState, ativadas pelo workload explícito `phase05`. Os contratos `economic.*` e `demography.*` partilham o resolvedor transacional; dinheiro, inventários, contratos, cidadãos e edifícios continuam nos registos canónicos existentes. A atualização de um save anterior opera numa cópia e não concede novamente recursos ao carregar.

A produção conserva um cursor temporal, trabalho fracionário inteiro em milésimos de lote, validade da taxa preparada, disponibilidade de insumos e trabalhadores efetivos. Alterações relevantes liquidam o intervalo anterior antes de preparar a próxima taxa. Máquinas e instalação possuem recursos, pagamento e prazos. Benefícios alimentares dos trabalhadores transferem produto real; comer continua a ser uma ação separada. Os três cérebros podem selecionar um turno curto para produzir alimento num empregador conhecido durante escassez, respeitando deslocação, horário e segurança.

Os índices derivados de trabalhadores são sincronizados após a confirmação das decisões empresariais, inclusive as tomadas pelo próprio motor. A reconstrução ao carregar deve produzir o mesmo índice que existia ao guardar. Os testes de fronteira guardam imediatamente após contratar ou despedir e verificam revisão, contadores, estado, RNG e scheduler futuros, sem ignorar diferenças consideradas apenas métricas.

`UrbanContextIndex` mantém projeções numéricas reconstruíveis de região, cidade e agregado por eventos confirmados. Não persiste outra população nem um segundo saldo. Empresas e o exterior fornecem contexto agregado; decisões e transferências individuais alteram a mesma verdade. A hierarquia completa de bairros/organizações ainda não está implementada.

O registo demográfico indica residência, trânsito ou exterior. O cidadão permanece adulto, vivo e identificável; estar fora não equivale a morrer. Contratos, reservas, salários e alojamento são tratados na transação de mudança. Os índices e coortes reconstruídos excluem emigrantes e retomam cidadãos no regresso, conservando o seu estado cognitivo. Esta primeira versão conserva o registo completo do emigrante; não o apresenta como arquivo individual compacto.

A persistência JSON mantém isolamento por snapshot quando solicitado. Checkpoints segmentados capturam a vista quiescente sem um clone mundial adicional, escrevem páginas imutáveis com hashes e ativam um manifesto consistente por compare-and-swap. A restauração segmentada transfere ownership dos registos recém-carregados ao runtime; o `fromSave` público continua a proteger o objeto de entrada. Leitura seletiva e cache limitada servem inspeção, não decisões com I/O síncrono. O complemento acrescenta journal de deltas confirmados e descarga financeira operacional; outros dados frios e o coletor de blobs ainda são futuros.

## Complemento: admissão e persistência operacional

A admissão de novos adultos usa DemographyDraft e o mesmo resolvedor: contas começam a zero, o exterior financia capital/tarifa, e habitação/vaga são reservadas até à chegada. Novos atores entram nos índices e coortes existentes com ordem reconstruível. A configuração antiga não é ativada silenciosamente em saves anteriores.

JournalStore guarda deltas canónicos de árvores de páginas, sequência, hashchain e recibos exatos por lote confirmado; a recuperação não executa decisões. ColdHistoryStore desloca transações financeiras de NPCs para páginas verificadas. A transformação representacional passa por StateResolver.archiveHistory sem alterar revisão ou RNG. As transações do jogador permanecem quentes para desafios. Snapshot portátil é assíncrono/hidratado; carregar checkpoints/journal valida as dependências antes de instalar motores. Ver docs/PHASE05_COMPLETION.md para APIs e fronteiras de durabilidade.


## Fase 06: memória operacional e cidade produtiva

O workload `phase06` é uma atualização explícita de `phase05`. `Simulation.fromSave` continua a clonar o input; inicializações idempotentes criam `mobility`, `industry` e `property`, nesta ordem, com schemas internos versionados. Os inventários, contas, edifícios, personagens e relógio anteriores continuam canónicos. Capital inicial industrial/construtor sai da tesouraria e é registado; reservas naturais e equipamento inicial são dotações finitas declaradas, sem reposição no load.

`IndustryEngine` prepara taxas por receita, trabalho presencial válido, equipamento, inputs e armazenamento; `industry.*` liquida a taxa anterior antes de a substituir. Pedidos de insumos procuram ofertas produtivas e expedem compras pagas por `mobility.ship`. O pão usa o motor alimentar anterior. Na implementação histórica da Fase 06, a presença da cadeia local desativava importações alimentares automáticas; a Fase 07 substitui essa condição por compras pagas perante défice real, descontando stocks e cargas locais/exteriores já pendentes. A contraparte exterior, os seus bens finitos e o tempo de transporte permanecem explícitos.

`MobilityEngine` usa o scheduler central para viagens pessoais e cargas locais. Duração, tarifa, percurso, capacidade reservada, atraso e chegada persistem. O índice de ocupação rodoviária é validado contra viagens/cargas; não duplica stock. Um cidadão em trânsito não pode trabalhar, reservar objetos ou concluir a posição antecipadamente. Rotinas populacionais e viagens do planeador usam o mesmo contrato. O transporte exterior conserva o seu livro de cargas separado: uma remessa pertence a um só motor.

`PropertyEngine` distingue propriedade canónica (`Building.ownerId`), ocupação e contratos de renda. Pagamentos e atrasados têm contrapartes reais. Terrenos e projetos reservam materiais, usam trabalhadores efetivos e pagam serviço por progresso; equipamento e clima podem bloquear obras. Concluir uma casa passa por `StateResolver.stageBuilding`, que cria conta vazia e ocupação vazia. A expansão produtiva aumenta instalações/armazenamento; não fabrica máquinas. As reservas demográficas e alterações de alojamento preparadas são verificadas em conjunto antes do commit.

`MemoryBudgetManager` coordena operações assíncronas de persistência por estimativas declaradas de bytes, fila FIFO, cancelamento e recuperação de caches. A simulação pausa desde o primeiro pedido até a fila drenar; relógio, RNG e tarefas não avançam pela pressão de memória. O orçamento padrão é 1 GiB de trabalho temporário declarado, não um teto de RSS nem o tamanho total do mundo residente.

O histórico financeiro frio anterior junta-se a biografias de cidadãos mortos sem consequências pendentes em `WarmArchiveStore`. Identidade, vínculos, obrigações e high-watermarks permanecem quentes. Checkpoint/journal copiam e validam dependências antes de ativar o runtime. `snapshotAsync` reconstrói deliberadamente uma cópia portátil completa; `exportSave` escreve a mesma sequência JSON com backpressure, substituindo campos arquivados em fluxo, sem materializar outro mundo ou livro financeiro completo. `CheckpointStore.readPath` hidrata um subcampo de um commit capturado para inspeção; ativar uma simulação ainda requer o seu estado operacional completo. SoA e cópia seletiva permanecem experiências isoladas, sem uma segunda fonte de verdade no runtime.


Na integração final da Fase 06, `IndustryEngine` filtra invalidações por inventário, trabalhadores atuais/anteriores e região da instalação. As referências de inventário são apenas sugestões reconstruíveis, sustentadas pelo copy-on-write do resolvedor, e não outro livro de stock. Acontecimentos de mercadoria de NPCs sem ligação à instalação deixam de produzir transações industriais. Frete emitido pelo próprio motor continua a acordar o fornecedor correto. As janelas máximas e regras de trabalho não foram reduzidas; revisão, contadores de atualizações e IDs derivados podem diferir da primeira implementação da Fase 06, pelo que essa comparação não é apresentada como equivalência binária entre versões. Save/load e avanço em blocos com a implementação final são comparados integralmente.

A ativação de um save conserva a fila persistida, incluindo tarefas terminais de formatos anteriores. Novas saídas de residentes cancelam imediatamente a tarefa de renda correspondente. Os handlers antigos ainda presentes terminam sem efeitos quando executados; ler um save não elimina tarefas silenciosamente. A regressão de 15 dias compara mundo, RNG e fila completos, sem normalização.

## Fase 07: observação causal e trabalho descartável

`FoodSupplyChainDiagnostics` observa eventos e amostras de produção, frete, retalho, emprego, poder de compra e refeições. A fome armazenada e a projeção diagnóstica de necessidades ainda não materializadas são campos separados. O observador mantém apenas registos pequenos por cidadão; não modifica o mundo nem participa no RNG. A correção económica elimina uma aquisição circular de materiais e permite reposição exterior paga quando os inputs locais e a carga pendente não satisfazem o objetivo. Uma compra fisicamente falhada pode gerar conhecimento local, sem notificar cidadãos distantes. Os argumentos causais e os limites estão em [docs/FOOD07.md](docs/FOOD07.md).

`CausalTurnScheduler` é opcional em `SimulationOptions` e nas APIs de restauração. Trabalha no mesmo mundo confirmado e usa consultas temporais limitadas (`peekUpcomingTimes`) do scheduler; não possui outro relógio. `prepareCausalTurns` admite trabalho pelo Memory Budget e prepara calendários, contactos e pontuações puras, por prioridade e até três fronteiras de eventos. `advance` cancela a preparação pendente e segue a ordem temporal original. No ponto de decisão real, argumentos exatos revalidam os resultados; um miss usa os mesmos cérebros convencionais. Efeitos físicos e RNG canónico permanecem no percurso normal.

`ComputationalCacheSystem`, em `core/computational-cache`, fornece namespaces persistentes Turn e World sobre um contrato de segmentos atómicos, leitura seletiva e remoção. Adaptadores Node, IndexedDB e memória usam os mesmos pedidos versionados e limites. O anfitrião fornece e persiste identidade de linhagem/ramo, schema, regras e configuração; dependências por operação evitam invalidação global. Entradas são reconstruíveis e não entram no save, journal ou checkpoint canónico. Ambas as camadas quentes são reclamáveis pelo Memory Budget. Encerrar normalmente exige aguardar `flush`/`close`; a eliminação das caches afeta recálculo, preservando o mundo.

A distinção cognitivo/físico é explícita: uma intenção pode continuar baseada em crença antiga mesmo se o recurso acabou. O resolvedor confirma disponibilidade e exclusividade na execução. O CTS atual não prepara planos completos do AutonomyEngine, projeções económicas gerais ou efeitos aleatórios arbitrários. Contratos, APIs e exemplos: [docs/CTS07.md](docs/CTS07.md).

`EngineProfiler07` é instrumentação operacional destacável: mede fases, comandos do resolvedor, eventos, cérebros e tipos de tarefa; amostragem V8 atribui custos estatísticos adicionais. Custos inclusivos sobrepõem-se e não se somam como componentes independentes. O runner retomável confirma hash portátil e checkpoint antes de substituir atomicamente o manifesto de progresso; a recuperação valida fonte, configuração e boundary antes de ativar a engine. Ver [docs/ENDURANCE07.md](docs/ENDURANCE07.md).

Na camada de mobilidade, `shelterContext` reconhece o próprio domicílio seguro, sem viagem ativa, para permitir necessidades privadas durante mau tempo. Comer em abrigo utiliza apenas alimento próprio existente; a seleção da intenção seguinte desconta a refeição já proposta na mesma transação. A projeção CTS inclui os mesmos campos e a identidade `brain-intention:v2`; uma entrada antiga torna-se um miss, sem migração do save ou do RNG. Não é um modelo novo de interiores.

O `WorldScheduler` conserva os limites explícitos da biblioteca. `Simulation.advance` adapta o teto por instante ao tamanho da fila pendente, com mínimo de 10.000 e máximo de um milhão, preservando o limite global e uma opção estrita do chamador. Isto permite uma cobrança finita de rendas de uma cidade grande; um callback que se reagenda indefinidamente no mesmo instante continua limitado. Nenhum motor ou cidadão recebe intervalos maiores para poupar trabalho.

O profiler do controlador liberta as suas referências ao runtime antes de carregar o checkpoint para comparação. Isso evita manter dois mundos alcançáveis durante o readback; não obriga o V8 a devolver RSS imediatamente. Perfis anteriores ficam preservados com a ressalva da ferramenta v1, separados da ferramenta `phase07-profile-v2`.

## Observação da Fase 08

A engine mantém o mesmo estado/scheduler/resolver/RNG da Fase 07. As alterações desta fase estão em ferramentas e testes. `EnduranceDiagnostics` acrescenta callbacks opcionais ao runner headless, sem serializar métricas no save. O observador de necessidades mantém contadores próprios, dados horários e 40 identidades determinísticas; o profiler limita buffers e separa fases/CPU de tempos de parede sobrepostos dos motores.

Um sidecar diagnóstico identificado pelo commit do checkpoint é sincronizado antes de `progress.json` selecionar a nova fronteira. A retoma recupera apenas esse estado e a cadeia confirmada; linhas de tentativas não confirmadas não contam nos relatórios. Fronteiras do audit runner permanecem alinhadas ao instante inicial, inclusive após uma paragem parcial. Checkpoints existentes são segmentados e partilham páginas imutáveis. Não existe uma segunda arquitetura temporal ou um mundo especulativo nesta auditoria.

O coletor e os gráficos leem JSONL/JSONL.gz sem hidratar mundos. Reconstruções industriais/imobiliárias usam `CheckpointStore.readPath`; contagens de ledger/recibos usam páginas verificadas uma a uma. Replays isolados carregam um único mundo, validam os hashes completos e libertam hooks antes do encerramento. A configuração normal não ativa journal, arquivo frio, CTS ou BCCS. Ver `docs/PHASE08_PROTOCOL.md` e os limites dos relatórios.

## Fase 09 — recuperação após execução falhada

`packages/core/src/recovery` define falhas tipadas, classificação, memória limitada, pesquisa pura e validação transacional. `packages/simulation/src/recovery` projeta informação percebida e executa apenas serviços existentes. `world.recovery` é um componente opcional versionado; `recovery.actor` e `recovery.stats` passam pelo mesmo ExtensionDraft/resolvedor. Um componente ausente permanece ausente em load normal.

O ARP não é um quarto cérebro. Uma falha real dos níveis 4/5 pode acordar um dos 32 cohorts derivados. O objetivo original sobrevive a falhas de pré-requisitos; no máximo seis falhas recentes, três subobjetivos e oito recibos recentes são mantidos por ator. O grafo temporário tem limites de nós, profundidade e tempo lógico. Custos de parede são telemetria externa, nunca critério canónico de interrupção. Nenhum stream RNG é consumido pelo planeador.

A cognição usa caixa/inventário próprios, personalidade efetiva, crenças recebidas e observação local. Pré-condições reais são revalidadas pelos serviços de compra, mobilidade, emprego e consumo. Uma fingerprint compacta da condição percebida acompanha o backoff; atualizar o índice de reativação não apaga a condição da falha. Mudanças confirmadas comunicam apenas identidades dos proprietários/recetores afetados, incluindo inventários alterados dentro de operações económicas e testemunhas explícitas de factos. Alterar stock distante não difunde conhecimento.

Uma opção alimentar conhecida como impossível fica temporariamente indisponível à escolha de rotina; os três cérebros conservam necessidades e pontuações existentes e podem selecionar trabalho/descanso. Essa escolha filtrada usa o caminho convencional, sem reutilizar intenção CTS preparada sem o filtro. Ações em curso e viagens são preservadas. Os adaptadores não consomem comida no início: a refeição habitual de vinte minutos termina no PopulationEngine. Restauro do journal e checkpoints inclui o componente, scheduler e RNG; tarefas ARP já existentes são preservadas mesmo quando vencem no instante do save interrompido. O instalador reconstitui apenas cohorts ausentes, mantendo a ordem temporal confirmada. Caches computacionais continuam descartáveis e independentes.

## Fase 10 — previsão de necessidades e abastecimento alimentar

O workload `phase10` acrescenta uma projeção curta ao processamento de decisão existente. O PNS estima a próxima oportunidade de compra a partir de compromissos e horários que o cidadão conhece. O abastecimento usa a mobilidade e a venda canónicas. O depósito é uma transferência de inventário validada no resolvedor, e a refeição efetiva retira uma porção e aplica a sua nutrição na conclusão da atividade.

A reserva doméstica tem uma chave por cidadão e habitação no inventário `life`. As mesmas regras de acesso são usadas pela rotina e pelo ARP. A previsão é reconstruída a partir do estado corrente e da agenda. Nenhuma tarefa especulativa precisa de ser persistida para continuar após um checkpoint. [Contratos, ativação e descarte de hipóteses](docs/PREDICTIVE_FOOD10.md)

## Fase 11 — orçamento, validade e paragem de abastecimento

O `PopulationEngine` usa o orçamento doméstico na compra. O prazo estimado de salário limita a projeção e a venda continua a depender de fundos presentes. Um registo compacto no cidadão preserva a última avaliação e compra. Os índices de renda e despesas são derivados do estado canónico e as condições do ponto de venda são consultadas quando há uma decisão efetiva.

A quantidade física continua em `LifeState.inventories`. `foodShelfLife` conserva lotes por detentor e produto, e acompanha a mudança de domínio para transporte ou porção reservada. Um único agendamento de validade é reconciliado após restauro. A rota normal pode guardar a continuação para casa ou trabalho no primeiro trajeto, com limites de distância, tempo e horário e confirmação da chegada. [Contratos e integração](docs/HOUSEHOLD_FOOD11.md)

## Fase 15.0 — espaços lógicos e acesso (opt-in)

`WorldState.spaces` é opcional e só existe com `Simulation.create({ spaces })` ou `fromSave(save, { spaces })` num workload com mobilidade persistente. `occupants[actorId] = spaceId` é a única fonte da localização interior; as contagens por espaço são derivadas. As entradas ligam o exterior ou outro espaço do mesmo edifício a um espaço. Cada passagem é uma proposta `space.pass` no resolvedor atómico e usa a mesma regra `evaluatePassage` que o runtime usa para registar recusas: presença física, porta, acesso público/residente/trabalhador a partir das ligações de casa e emprego, e lotação. Uma recusa só incrementa `space.refuse`, que o resolvedor revalida. Sair para o exterior nunca é bloqueado. Em qualquer commit que mova, despache, mate ou retire residência a um ocupante, o resolvedor emite `space.release`; a integridade do save rejeita ocupação fantasma ou excesso de lotação. [Relatório da etapa](artifacts/phases/phase-15/15.0-spaces/REPORT.md)
