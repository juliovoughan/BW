# Blackwater Engine · Blackwater Bay Prototype

Protótipo original de uma engine de simulação persistente, determinística e independente da renderização. Blackwater Bay é uma pequena cidade costeira de Nova Jersey: os cidadãos adultos trabalham, descansam, procuram abrigo e mantêm memórias enquanto o ambiente e o relógio avançam.

O objetivo desta versão é demonstrar a fundação técnica. Não é o jogo completo descrito na visão de longo prazo.

## Fase 13 — execução canónica e cache de ações

O modo `phase13` distingue compromissos e execução admitida de janelas de trabalho calculadas para a fila futura. A limpeza do cache força a reconstrução local, e o contrato valida a próxima janela antes da admissão. A compra preventiva reavalia o défice alimentar e o resolvedor confirma a falha observada junto da suspensão e do prazo do ARP. [Execução e verificação](PHASE13.md) · [Changelog em TXT](CHANGELOG_FASE_13.txt)

## Fase 12 — intenções, ações e conhecimento

O modo `phase12` ativa a fila persistente dos residentes. Rotinas, objetivos pessoais, ARP e previsão alimentar passam pelo mesmo contrato de compra de comida. A fila também coordena refeições, aproximação, trabalho, descanso, abrigo e interações representativas. A disponibilidade real é verificada na execução, e a reação antecipada de cada residente depende da informação a que teve acesso. [Como executar e migrar](PHASE12.md) · [Changelog em TXT](CHANGELOG_FASE_12.txt)

Passaram 736 testes, 30 dias com 3.000 habitantes e um dia com 10.000. O save mensal foi verificado por restauro independente. O controlo dos primeiros quatro dias encontrou mais fome crítica e mais falhas do ARP na nova variante. [Resultados e limites](artifacts/phases/phase-12/phase-summary.md)

## Fase 11: orçamento, validade e deslocações

Em `phase11`, o residente reserva dinheiro para despesas conhecidas, escolhe quantidades de comida com base no uso antes da validade e pode incluir uma paragem real no mercado numa viagem existente. O complemento passou a prever a cobertura dos lotes separadamente e corrigiu o ciclo de compras observado quando havia uma refeição própria disponível. Com 3.000 habitantes durante 30 dias, foram 277.492 pernas aceites e 5,60% de fome crítica horária. Na Fase 10 foram 308.729 e 4,60%, respetivamente. O modo é opt-in. [Regras e ativação](PHASE11.md) · [Changelog curto](CHANGELOG_FASE_11_LOTES.txt)

## Fase 10: alimentação preditiva

O workload `phase10` separa a compra da refeição. Os residentes podem prever uma falta de comida, comprar uma pequena reserva, transportá-la e guardá-la em casa para consumir mais tarde. Foram concluídos 30 dias com 3.000 habitantes e um dia com 10.000. [Ativação e validação](PHASE10.md) · [Changelog curto](CHANGELOG_FASE_10.txt) · [Evidências em ZIP](artifacts/phase-10-evidence.zip)

## Fase 09: recuperação após falhas importantes

O complemento sobre alimentação reproduziu e corrigiu um bloqueio do ARP que provocava viagens repetidas entre casa e trabalho. A nova simulação de 30 dias terminou com 627 residentes em fome grave às 7h, contra 2.041 no ensaio original. A entrega original e a investigação estão disponíveis juntas. [Relatório em TXT](CHANGELOG_FASE_09_COMPLETO.txt) · [Pacote completo em ZIP](artifacts/phase-09-com-food.zip)

O workload explícito `phase09` acrescenta o Adaptive Recovery Planner aos sistemas urbanos da Fase 06/07. O ARP só é elegível para ações **4 — importantes** e **5 — vitais**: não planeia recuperação de ações fúteis nem de conversas opcionais ou socialmente importantes (níveis 1–3). Usa falhas observadas, informação própria e oportunidades conhecidas; compras, viagens, contratos, trabalho e refeições continuam a usar os serviços reais e o resolvedor.

A validação final passou **615 testes em 89 ficheiros**, com typecheck, conteúdo e build aprovados. O ensaio com 3.000 habitantes completou 30 dias e o stress com 10.000 completou um dia. No último dia do ensaio principal, 2.041 dos 2.999 residentes tinham fome ≥90 às 07:00. No teste histórico de 24 horas, os dois cidadãos acompanhados reduziram as suas tentativas falhadas de refeição de 47 para uma cada. Ambos continuaram sem conseguir comer. [Changelog curto](CHANGELOG_FASE_09.txt) · [Resultados do ensaio](artifacts/phases/phase-09/final-outcomes.md)

A recuperação mantém um objetivo original compacto, memória limitada de falhas e backoff por condição/alvo. Bloquear uma compra impossível não impede trabalhar ou descansar. O ARP não concede recursos, garante emprego ou elimina fome. Os [contratos e limites](docs/recovery.md), o [índice da fase](PHASE09.md) e as [evidências](artifacts/phases/phase-09/phase-summary.md) distinguem implementação, testes, experiências rejeitadas e ensaios efetivamente concluídos.

```sh
# Execução urbana e recuperação; sem renderização.
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase09-run.ts --directory artifacts/runs/phase-09/example --population 3000 --days 30 --seed phase06-endurance-v1 --max-blocks 1
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase09-run.ts --directory artifacts/runs/phase-09/example --resume true --max-blocks 7
```

Saves antigos não recebem ARP implicitamente. Para um save urbano `phase06`, usar `Simulation.fromSave(save, { recovery: true })`; para workloads mais antigos, pedir explicitamente `{ workload: 'phase09', recovery: true }`. A migração atua na cópia carregada, com componente `recovery.version: 1`; o envelope portátil mantém compatibilidade. CTS continua desligado por padrão. Esta fase não acrescenta interface, arte ou novas mecânicas económicas.

## Fase 08: auditoria de 3.000 habitantes durante 60 dias

A auditoria concluiu **60/60 dias lógicos**, mantendo o runtime da Fase 07 (`999fc2f`, impressão digital `aa2463bf…d2abe`). Não acrescentou mecânicas nem alterou necessidades, salários, preços, RNG, cérebros ou produção. O ensaio usou a seed `phase06-endurance-v1`, workload `phase06`, CTS desligado e seis processos sequenciais de dez dias.

Foram preservados **61 hashes diários**, **1.441 leituras horárias** e o acompanhamento de 40 cidadãos. Restauração final e continuações dos checkpoints **10→11 e 50→51** reproduziram os hashes completos. Os primeiros 31 limites também coincidem com a execução anterior da Fase 07.

A fome combina oferta inicial, acesso sob inundação, horários e privação monetária persistente. Alguns cidadãos renovam tentativas de comer sem dinheiro durante semanas. No fim, há 645/3.000 residentes com fome ≥90 às 07:00; esse snapshot não descreve todas as horas do dia. Não se certifica vida normal para todos.

O percurso registou 137,11 min de CPU e 127,09 min de parede nas tentativas, RSS máximo 5.001,95 MiB e crescimento do save de 13,4 para 370,9 MB. Checkpoints/exportação e o ledger/recibos são as prioridades de escala. Os dados não demonstram uma fuga geral de memória. O processo usou heap declarado de 5 GiB num container de 8 GiB; não é um teste Android.

Ler o [índice da auditoria](docs/PHASE08.md), os [sete relatórios](artifacts/phases/phase-08/report-01-executive.md) e o [protocolo](docs/PHASE08_PROTOCOL.md). Os dados brutos são JSONL comprimidos com hashes, separados dos resumos; nenhum save gigante é incorporado no changelog.

```sh
# Novo ensaio; usar um diretório novo e manter fonte/configuração para retomar.
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase08-run.ts --directory artifacts/runs/phase-08/audit60 --population 3000 --days 60 --workload phase06 --seed phase06-endurance-v1 --max-blocks 10
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase08-run.ts --directory artifacts/runs/phase-08/audit60 --resume true --max-blocks 10
node --import tsx tools/audit/phase08-report.ts --directory artifacts/runs/phase-08/audit60 --reports artifacts/runs/phase-08/reports
```

O runner não continua quando o seu processo ou o ambiente encerram. Um ensaio já concluído permanece concluído; não editar o seu manifesto para simular outra duração. Journal e BCCS não são instanciados pelo percurso padrão; operações não ativas não são apresentadas como benchmarks de custo zero.

## Fase 07: diagnóstico, resistência e preparação causal

Esta fase trabalha exclusivamente na engine. Corrige bloqueios de abastecimento pago, aquisição de materiais, refeições/descanso em abrigo e rajadas finitas de tarefas. Acrescenta diagnóstico alimentar, profiling por subsistema, ensaios retomáveis e CTS experimental com Turn Cache e World Cache persistentes e descartáveis. O scheduler convencional é o caminho por omissão. O [estado verificado da Fase 07](docs/PHASE07.md) distingue implementação, resultados e limitações; contratos em [CTS07](docs/CTS07.md), [FOOD07](docs/FOOD07.md) e [ENDURANCE07](docs/ENDURANCE07.md).

A validação final passou **504 testes em 68 ficheiros**, TypeScript, validação de conteúdo e build. Os ensaios corrigidos concluíram **300 habitantes/30 dias**, com 31 hashes diários idênticos entre execução contínua e retoma, **3.000/30 dias** e **10.000/um dia**. No dia 15 comparável, 213 dos 2.968 residentes tinham fome ≥90 às 07:00, contra 2.670/2.856 na reprodução anterior. No dia 30 corrigido foram 530/3.000 (17,67%); houve também uma recaída para 1.762/2.984 no dia 23. É recuperação parcial e oscilante, sem prova de equilíbrio sustentado ou ausência de fome noutras horas.

O CTS preservou os estados nos workloads comparados, mas as medições repetidas mostram custo adicional de CPU e pouca reutilização. Permanece **opcional e desligado por padrão**; não há alegação de aceleração geral ou redução geral de RSS.

```sh
npm run diagnose:food -- --population 300 --minutes 1440 --sample-minutes 60 --output artifacts/runs/phase-07/food.json
npm run profile:phase07 -- --population 300 --minutes 1440 --output artifacts/runs/phase-07/profile.json
npm run test:phase07-endurance -- --directory /tmp/blackwater07-300 --population 300 --days 30 --max-blocks 1
npm run test:phase07-endurance -- --directory /tmp/blackwater07-300 --resume true
npm run benchmark:cts -- --populations 100 --wait-budgets 0,8,32 --repetitions 5 --warmups 1 --output artifacts/runs/phase-07/cts.json
```

A retoma é explícita e exige a mesma configuração e fonte do runtime. Um ensaio incompleto mantém o último checkpoint confirmado e as métricas de todas as tentativas. Nada continua a executar depois de o processo ou o ambiente ser encerrado. As caches são independentes dos saves e do journal; apagá-las obriga apenas a recalcular trabalho.

## Fase 06: engine e ferramentas headless

O workload **`phase06`** acrescenta produção multissetorial, habitação/construção e mobilidade regional à simulação existente. Ativação explícita: os defaults do protótipo e os saves anteriores conservam as suas regras. Não foram acrescentados ecrãs ou controlos do jogo nesta fase.

```sh
npm run headless -- --workload phase06 --population 100 --minutes 4320 --stream
npm run headless -- --workload phase06 --population 100 --minutes 1440 --checkpoint-store /tmp/blackwater06 --archive-history --archive-warm --save /tmp/blackwater06.json
npm run headless -- --load-checkpoint /tmp/blackwater06 --minutes 1440 --stream
npm run benchmark:phase06 -- --populations 100,300 --repetitions 5 --warmups 1
npm run test:phase06-endurance -- --population 300 --days 30 --variants hot,tiered
```

O ensaio maior completou 15 dias a partir de 3.000 cidadãos e encontrou défice alimentar grave. A resposta produtiva e o acesso a alimentos continuam parciais; integridade e persistência foram verificados sem forçar equilíbrio.

O último comando é uma auditoria prolongada, com vários percursos independentes; não é o tempo de um único avanço. Os relatórios completos, incluindo falhas, estão em [artifacts/phases/phase-06](artifacts/phases/phase-06). A classificação funcional e as limitações estão em [docs/PHASE06.md](docs/PHASE06.md), com contratos de memória em [docs/MEMORY06.md](docs/MEMORY06.md).

O changelog de leitura rápida está em [CHANGELOG_RESUMIDO.md](CHANGELOG_RESUMIDO.md) e [CHANGELOG_RESUMIDO.txt](CHANGELOG_RESUMIDO.txt). O TXT integral contém todos os logs e pode ser demasiado grande para abrir na interface; use o [ZIP completo](artifacts/changelog-completo.zip).

## Executar

Requer Node.js 22.12+ (validado com Node 24) e npm.

```sh
npm ci
npm run dev
```

Abrir `http://localhost:5173`. Para abrir num navegador Android, executar no computador com `npm run dev -- --host 0.0.0.0` e visitar `http://IP_DO_COMPUTADOR:5173` no telemóvel na mesma rede, permitindo a porta no firewall. O endereço deve apontar para a máquina que executa o Vite; `localhost` no telemóvel aponta para o próprio telemóvel. Em Codex Cloud, usar o encaminhamento de portas disponibilizado pelo ambiente.

```sh
npm run check                    # tipos, testes, conteúdo e build
npm run test:browser             # teste real Chromium; inicia Vite se necessário
npm run test:life-browser        # playtest dos cenários, objetos e ciclo económico
npm run test:development-browser # playtest de personalidade, reputação e competências
npm run test:social-browser      # grafo social, conhecimento, planos e inspeção pura
npm run build
npm run preview                 # servir dist, porta padrão 4173
npm run headless -- --population 300 --minutes 1440 --seed minha-cidade --save artifacts/cidade.save.json
npm run headless -- --load artifacts/cidade.save.json --minutes 1440
npm run headless -- --scenario worker --name Riley --trait patient --minutes 1440
npm run headless -- --challenge first-paycheck --minutes 60
npm run inspect -- --load artifacts/cidade.save.json --id npc-00001
npm run inspect -- --load artifacts/cidade.save.json --id player
npm run validate:content
npm run validate:content -- --file caminho/pack.json --templates artifacts/novos-textos.json
npm run benchmark               # cenário simples; para medições repetidas usar benchmark:phase04
npm run benchmark:phase04 -- --repetitions 5 --warmups 1 --output artifacts/runs/phase04-benchmarks.json
npm run profile:population -- --population 3000 --minutes 1440 --output artifacts/runs/population-profile.json
npm run benchmark:compaction -- --workload phase04 --population 300 --output artifacts/runs/compaction.json
npm run test:phase04-endurance -- --population 300 --days 90 --output artifacts/runs/phase04-endurance.json
npm run test:endurance -- --population 300 --days 8
npm run verify:phase -- 04       # apenas antes de registar a fase; usa o próximo número depois do arquivo
npm run report:phase -- --output /tmp/blackwater-completo.txt  # gerar a transcrição integral num ficheiro separado
```

As ferramentas da Fase 06 usam `artifacts/runs` por omissão e recusam substituir arquivos registados. Ao repetir ferramentas antigas, indicar `--output artifacts/runs/...` como nos exemplos, para conservar as evidências históricas.

O teste de browser usa `/usr/bin/chromium` por padrão; `CHROMIUM_PATH` permite escolher outro executável. Em máquinas sem Chromium, instalar o browser do Playwright (`npx playwright install chromium`) e definir o caminho, ou adaptar a opção do teste. As métricas executadas estão em [BENCHMARKS.md](BENCHMARKS.md).

O modo headless avança todo o período por padrão; acrescentar `--interruptible` permite parar no primeiro acontecimento relevante. `inspect` aceita também `--minutes`, `--population` e `--seed`; `npc-00001` é Mira Ward, a cidadã manual. O validador gera apenas textos/idiomas em falta num pack estruturalmente válido, exige um ficheiro de saída novo e continua a reportar os erros de cobertura até o autor preencher e incorporar os textos. O pack demonstrativo completo não gera templates em falta.

## Protótipo jogável

WASD/setas e controlos táteis movem o jogador. Cada deslocação consome minutos lógicos; a apresentação interpola a posição. Arrastar a cena desloca a câmara; a roda e os botões controlam o zoom. Selecionar um cidadão permite consultar o estado e conversar quando estiver próximo. A interface oferece avanço temporal, tempestade demonstrativa e save/load local. Os controlos exatos também aparecem no jogo.

O mundo não avança em tempo real enquanto o jogador fica parado. As ações WEGO fazem o relógio e as decisões pendentes avançarem. Uma ação longa pode parar num acontecimento relevante. O save usa IndexedDB no navegador e fica associado à origem/porta utilizada; limpar os dados do navegador remove-o. O painel técnico também permite exportar/importar o mesmo save JSON usado pelas ferramentas Node. A URL aceita `?population=300&seed=minha-cidade` para criar um cenário novo; a interface admite até 3.000 cidadãos e as ferramentas headless permitem cenários maiores.

## Funcionalidades reais

- Relógio lógico, streams de RNG independentes e fila temporal central com heap, prioridades, dependências, cancelamento, wake e limites contra loops.
- Estado serializável, comandos atómicos, conflitos de recursos, event bus tipado, auditoria de integridade e saves versionados.
- População adulta gerada com moradias e empregos coerentes; cidadãos manuais e procedurais usam os mesmos componentes.
- Três algoritmos partilhados de decisão, seleção por distância com histerese, promoção individual por 60 minutos após iniciar conversa, rotinas, necessidades, memória, deslocações abstratas e salários pagos por contas finitas.
- Cinco regiões persistentes; calendário, estações, duração dos dias, clima determinístico, tempestades, maré/inundação, solo, vegetação, evolução de fogo existente e fauna agregada simplificados.
- Eventos e textos em JSON, condições, escolhas, consequências persistentes, localização pt/en, preferências de conteúdo e validador de cobertura.
- Cena isométrica PixiJS v8 com arte programática original, ordenação por profundidade, luz diária, câmara e controlos desktop/toque.
- Ferramentas headless, inspeção de cidadãos, métricas e benchmarks reproduzíveis.
- Mercados com bens finitos, compras atómicas, produção por receitas, abastecimento pago e preços por escassez. NPCs consomem comida real e compram quando a despensa termina.
- Contratos, vagas de entrada e uma função qualificada por nível de serviço, demissão, salários por minutos de turno e despesas recorrentes com dívida sem saldo negativo.
- Objetos com ações declarativas: cama, banco, refeição, lavatório, estante e posto de trabalho; reserva exclusiva, duração, interrupção e retomada de save a meio da ação.
- Criação adulta configurável por cenários `homeless`, `newcomer`, `worker` e `heir` (cinco milhões de dólares). Aparência, condições do cenário e no máximo um traço livre de personalidade; antecedentes, reputação e marcos têm componentes próprios.
- Desafios executáveis `first-paycheck` e `self-sufficient` com personagens fixos, objetivos persistentes e recompensa. O exemplo de mestria mágica fica explicitamente indisponível até existir magia real.
- Desenvolvimento comum a jogador e NPCs: personalidade reforçada por comportamentos em dias distintos, reputação coletiva por comunidade e competências aprendidas com a prática. O desuso reduz o nível de competências aprendidas sem as apagar; a reputação não desaparece só com o tempo.
- Evidências deduplicadas e persistentes ligam trabalho, leitura e interações sociais às consequências; o scheduler processa lotes, retoma saves pendentes e agenda apenas os prazos de desuso necessários.

Na aba **Vida** do observatório estão os comandos de teste da engine: aproximar de objetos/lojas, utilizar, comprar, procurar emprego e criar mundos com os dois métodos. A aparência e os cenários também são APIs headless; este painel não é a UI final de criação do jogo. Concluir leituras em sete dias lógicos distintos pode atribuir `curious`; repetir várias vezes no mesmo dia continua a treinar estudo, mas conta uma única vez para personalidade. A inspeção mostra personalidade, competências, reputação local, antecedentes e marcos. As regras e APIs estão em [docs/DEVELOPMENT_ENGINE.md](docs/DEVELOPMENT_ENGINE.md).

## Fase 04

Os novos mundos incluem encontros NPC–NPC, relações direcionais, informação com fontes e crenças distintas da verdade, rumores limitados e objetivos profissionais persistentes. O planeador usa prática e emprego reais. O inspector social apresenta contactos paginados, memórias, conhecimentos e planos; `?profile=1` ativa os custos medidos da sessão.

A ecologia simula veados/raposas e migração entre habitats. O frete exterior reserva bens e pagamentos, mantém carga em trânsito e pode atrasar por condições ambientais. A compactação opcional conserva os recibos de desenvolvimento por codificação exata.

Saves antigos mantêm o seu workload. A atualização explícita e a exportação compactada podem ser feitas em Node:

```sh
npm run headless -- --load artifacts/antigo.save.json --workload phase04 --minutes 0 --save artifacts/atualizado.save.json
npm run headless -- --population 300 --minutes 1440 --profile --compact --save artifacts/cidade.save.json
```

Contratos, APIs, estados reais e limites estão em [docs/PHASE04.md](docs/PHASE04.md). A carga `phase03` continua disponível para comparação equivalente; os custos da carga expandida são medidos separadamente.

## Fase 05 — engine económica e persistência

A Fase 05 é ativada explicitamente por `createSimulation({workload:'phase05'})` ou `--workload phase05`. O protótipo gráfico e o workload padrão `phase04` foram preservados; esta fase não acrescenta interface, animações ou controlos.

A economia nova usa tempo produtivo, trabalhadores presentes, qualificações, fornos, insumos e armazenamento. Empresas observam procura física/efetiva, vendas e custos; ajustam preços, pessoal e projetos pagos com prazos, podendo encerrar e conservar dívidas. Frete possui capacidade partilhada, preços externos e stocks finitos. A migração paga e agendada liberta empregos/habitação e conserva identidade, relações e objetivos; emigrantes ficam fora das rotinas urbanas. O complemento acrescenta admissão de novos adultos com vaga, habitação, viagem e capital transferido do exterior; o regresso também funciona.

```sh
npm run headless -- --workload phase05 --population 300 --minutes 1440 --checkpoint-store artifacts/cidade05
npm run headless -- --load-checkpoint artifacts/cidade05 --minutes 1440 --checkpoint-store artifacts/cidade05
npm run headless -- --workload phase05 --population 300 --minutes 1440 --stream --save artifacts/cidade05.save.json
```

Os checkpoints segmentados usam buffers limitados, hashes, reutilização de páginas e confirmação transacional de uma época. A simulação pausa comandos durante a gravação. Há adaptadores para ficheiros, memória e IndexedDB; o JSON antigo continua legível. O complemento acrescenta journal de deltas em fronteiras duráveis e descarga do histórico financeiro. Outros dados operacionais continuam na RAM; não há paginação integral por decisão.

Ver [estado real da Fase 05](docs/PHASE05.md), [persistência](docs/PERSISTENCE05.md), [memória](docs/MEMORY05.md), [logística](docs/LOGISTICS05.md) e [demografia](packages/core/src/demography/README.md). Os resultados atuais e limitações medidos ficam em [BENCHMARKS.md](BENCHMARKS.md), no [resumo da fase](artifacts/phases/phase-05/phase-summary.txt) e nas [evidências completas](artifacts/phases/phase-05).

## Complemento da Fase 05

Admissão autónoma de novos adultos, journal com recuperação/deduplicação e histórico financeiro em armazenamento estão operacionais. Os testes de integração incluem continuidade, falhas de gravação, consolidação, reservas e competências após carregar. Ver [APIs, comandos e limites](docs/PHASE05_COMPLETION.md) e [evidências novas](artifacts/followups/phase05-completion).

```sh
npm run headless -- --workload phase05 --population 300 --minutes 4320 --batch-minutes 720 --journal-store artifacts/city-journal --archive-history --keep-recent 64
npm run headless -- --load-journal artifacts/city-journal --journal-store artifacts/city-journal --minutes 1440 --archive-history
```

Saves anteriores mantêm a política de imigração antiga até ativação explícita pela API. O histórico frio implementado é financeiro; relações e conhecimento continuam ativos. O journal persiste lotes confirmados, sem um WAL de cada comando interno. A escrita ficou mais rápida nos cenários medidos, mas o pico RSS grande aumentou. Detalhes em [BENCHMARKS.md](BENCHMARKS.md).

## Limitações

As rotinas dos NPCs representam deslocações e atividades em tempo lógico, sem navegação física completa, inclusive no nível cognitivo individual. Não há envelhecimento contínuo, natalidade, sistema médico completo, macroeconomia multissetorial completa, justiça, veículos, construção livre, organizações autónomas ou magia funcional. A morte e o arquivo existem como operação do núcleo; não há ainda um modelo epidemiológico ou de mortalidade natural. A ecologia tem duas espécies contadas e tiers por distância que partilham equações; não há animais individuais nem dois cérebros animais completos, ignição ou propagação de fogo entre regiões.

O mapa visual é uma área costeira pequena; as outras regiões existem no estado lógico e nos painéis de observação. O emprego, objetivos e relações têm integrações funcionais e limitadas; não constituem uma sociedade ou carreira completas. A narrativa demonstrativa não contém conteúdo sexual explícito. Idioma e categorias permitidas/ocultas são opções da API narrativa, sem menu de preferências ou persistência dessas opções no save. As verificações de idade incidem sobre os personagens simulados.

O código foi preparado para browser e ferramentas Node, com persistência offline. O empacotamento Capacitor/Android, instalação PWA, cache de assets e perfil de desempenho em dispositivos reais ficam para expansão. A primeira instalação de dependências precisa de rede; o jogo em execução não usa APIs nem modelos generativos.

Os efeitos sociais e profissionais são demonstrativos: oito personalidades, três competências e duas reputações locais, sem um modelo completo de carreira ou de julgamento social individual. Recibos processados podem ser compactados sem apagar IDs. Histórico financeiro, factos e biografias ainda exigem uma política de longo prazo; não são descartados automaticamente.

O ensaio histórico da Fase 04 com 3.000 habitantes por 30 dias manteve integridade e determinismo, mas terminou com 2.250 cidadãos com fome igual ou superior a 90/100 às 07:00 lógicas. Esse indicador é uma observação do estado final; continuidade técnica não demonstra equilíbrio económico nem satisfação das necessidades. Abastecimento, capacidade produtiva e decisões alimentares precisam de uma próxima iteração; os saves também continuam a crescer significativamente.

## Estrutura

```text
packages/core        estado, RNG, eventos, resolvedor, scheduler e saves
packages/simulation  população, cérebros, ambiente, navegação e runtime
packages/content     schemas, JSON, narrativa e cobertura
apps/game            PixiJS, HTML/CSS, input e inspeção gráfica
apps/tools           headless, inspeção e validação de conteúdo
tools/benchmark      cenários de escala e geração de relatórios
tools/report         arquivo verificável e relatório TXT de cada fase
tests                integração e teste de browser
docs                 contratos de expansão
artifacts            resultados medidos
```

Ver [ARCHITECTURE.md](ARCHITECTURE.md), [DECISIONS.md](DECISIONS.md) e [ROADMAP.md](ROADMAP.md).

## Verificação desta entrega

A entrega inicial da Fase 05 passou 287 testes em 39 ficheiros, TypeScript, validação de conteúdo e build. O complemento passou 326 testes em 45 ficheiros e cinco verificações adicionais de journal/histórico em Chromium com IndexedDB real. Na entrega inicial, os quatro playtests do protótipo passaram (26 verificações) e sete verificações adicionais exercitaram checkpoints IndexedDB num documento vazio. Os testes incluem saves feitos imediatamente após contratação e despedimento: a execução restaurada preserva o mesmo estado futuro. O digest de verificação lê todos os campos por blocos, sem construir uma string mundial adicional. As evidências são preservadas na pasta da fase.

Na entrega inicial, os ensaios de 300 NPCs/90 dias, 3.000/30 dias e 10.000/um dia passaram com hashes completos equivalentes após restauração. A série final tem 90 processos de benchmark; a comparação específica de memória tem 36. O save de 3.000/30 dias chegou a 202 MiB, e o checkpoint do dia 15 levou cerca de 119 segundos: o histórico integral e a latência de gravação continuam a exigir trabalho. Resultados, tentativas e limites estão em [BENCHMARKS.md](BENCHMARKS.md).

A verificação final da Fase 04 passou 236 testes em 30 ficheiros, TypeScript, validação de conteúdo e build. Os quatro playtests Chromium cobriram 26 verificações distintas, incluindo desktop e viewport móvel emulado. O teste dirigido do digest de saves foi repetido após acrescentar IDs numéricos à cobertura. A Fase 03 tinha 205 testes em 20 ficheiros; esse resultado histórico permanece no seu arquivo. Nos arquivos de código sem `.git`, o caso que extrai os commits históricos é explicitamente ignorado; os relatórios históricos verificados acompanham o projeto.

Para leitura rápida, use o [changelog resumido](CHANGELOG_RESUMIDO.md). O relatório integral também está no [ZIP para download](artifacts/changelog-completo.zip), que deve ser extraído antes de abrir.

O [CHANGELOG_E_TESTES.txt](CHANGELOG_E_TESTES.txt) reúne o changelog, metadados e relatórios integrais disponíveis de cada fase. Os [arquivos por fase](artifacts/phases) conservam os dados originais e manifests com hashes; a ferramenta rejeita alterações em fases já registadas. Os testes antigos sem nomes ou durações individuais preservados estão identificados como dados não registados, sem inventar resultados retroativos. Ver [tools/report/README.md](tools/report/README.md) para registar futuras fases.

`verify:phase` captura tipos, casos individuais Vitest, conteúdo, build e playtests Chromium; na Fase 04 inclui o inspector social, benchmarks repetidos, compactação e três ensaios prolongados. Conserva saída e metadados por comando. O registo da fase e a geração do TXT são uma etapa separada, depois de todos os resultados finais e do commit de implementação existirem. Para uma nova fase, escolher o número seguinte; os arquivos já registados não devem ser sobrescritos.

O [teste Chromium](artifacts/browser-checks.json) verifica movimento por teclado/controlos de ponteiro, escolha social persistente, tempestade com abrigo, save/load IndexedDB após recarregar a página e layout móvel. A emulação móvel não substitui testes num Android real. Capturas: [desktop](artifacts/phases/phase-05/screenshots/prototype-desktop.png) e [móvel](artifacts/phases/phase-05/screenshots/prototype-mobile.png).

O [playtest de vida](artifacts/life-browser-checks.json) cobre criação personalizada, refeições, save/load durante descanso e um desafio concluído por trabalho e compra. Capturas da bancada: [desktop](artifacts/life-desktop.png) e [móvel](artifacts/life-mobile.png). A API e os limites de cada sistema estão em [docs/LIFE_ENGINE.md](docs/LIFE_ENGINE.md).

O [playtest social](artifacts/social-browser-checks.json) verifica seleção, paginação, leitura sem alterar o save, profiling e ausência de overflow horizontal. Capturas: [desktop](artifacts/social-desktop.png) e [móvel](artifacts/social-mobile.png).

Os [ensaios históricos da Fase 04](artifacts/phases/phase-04/endurance.json) completaram 300 NPCs por 90 dias, 3.000 por 30 dias e 10.000 por um dia, com hashes completos equivalentes após normalizar apenas a representação dos recibos. A primeira tentativa histórica de 3.000 falhou por memória da ferramenta e foi preservada; a repetição passou após separar processos e calcular o digest em fluxo. Esses resultados e os 90 processos de benchmark dessa fase permanecem identificados como históricos em [BENCHMARKS.md](BENCHMARKS.md). Os resultados novos usam o arquivo separado da Fase 05. Foi preparada uma workflow de CI; a execução remota depende de o repositório ser colocado no GitHub.
