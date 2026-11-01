# Sociedade autónoma, objetivos e expansões da Fase 04

Resultados atuais: 236 testes, quatro playtests Chromium com 26 verificações distintas, 90 execuções de benchmark e resistência de 300/90 dias, 3.000/30 dias e 10.000/um dia. A integridade e continuidade passaram nos cenários medidos; o diagnóstico económico revelou produção insuficiente para 3.000 habitantes e crescimento elevado do histórico. Os estados funcionais e limites abaixo não significam equilíbrio económico. Ver [BENCHMARKS.md](../BENCHMARKS.md) e [evidências da fase](../artifacts/phases/phase-04).

## Estado e migração

Os novos mundos usam `workload: 'phase04'`. A engine preserva o relógio, RNG por streams, resolvedor atómico, três cérebros partilhados e scheduler existentes. Não há um segundo relógio social ou ecológico.

O envelope do save continua em versão 1 e a extensão de vida em versão 2. `society`, `autonomy`, `ecology` e `transport` são extensões opcionais, cada uma em versão 1. A configuração persistente identifica o workload e, quando personalizados, os limites cognitivos humanos. Um save que declare a configuração da Fase 04 sem as suas extensões é rejeitado.

Saves anteriores continuam no seu workload quando carregados. A atualização é explícita e trabalha numa cópia:

```ts
const legacy = createSimulation({ seed: 'cidade', population: 300, workload: 'phase03' });
const modern = Simulation.fromSave(legacy.snapshot(), { workload: 'phase04' });
const configured = createSimulation({ population: 300, brainDistances: { individual: 600, batch: 2000, hysteresis: 80 } });
```

Tempo, RNG, fundos, bens, cidadãos e tarefas anteriores são preservados na atualização. O exterior reutiliza a despensa finita existente e recebe uma conta inicialmente vazia. A fauna antiga tinha valores fracionários; ativar a nova ecologia converte herbívoros/predadores para contagens inteiras arredondadas. Esse é um novo modelo ecológico, não uma continuação numérica idêntica do modelo agregado anterior. As aves mantêm a evolução ambiental anterior.

## População e diagnóstico

`population.profiling.enabled = true` ativa medições fora do estado canónico. `population.profiling.snapshot(id?)` devolve uma cópia destacada das operações, dos custos por cérebro e dos contadores por cidadão. As categorias incluem elegibilidade, contexto, leitura de estado, necessidades, habilidades, interação social, utilidade, planeamento, consequências e agendamento. Coortes e algumas categorias contêm outras medições: os tempos não devem ser somados como parcelas independentes.

A otimização elimina clonagens profundas de reputações que eram feitas apenas para ler um booleano. As consultas públicas continuam a devolver cópias. O workload da Fase 03 conserva escolhas, intervalos, eventos e saves. No workload expandido, IDs afetados nos eventos permitem acordar coortes específicas por cidadão ou região. Os índices regionais e espaciais são reconstruíveis, não são persistidos como uma segunda verdade.

O índice espacial humano usa buckets e limites de candidatos/exame, sem comparar globalmente todos os pares. As coortes populacionais continuam estáveis, até 128 cidadãos. Não foi introduzido reagrupamento geral por atividade nem um worker de simulação.

## Social Graph e informação

`world.society.actors[id]` contém contactos direcionais, conhecimento recebido, crenças e memórias estruturadas. Familiaridade, afinidade, confiança, respeito, amizade, rivalidade e proximidade emocional são valores distintos. Uma avaliação de A sobre B não obriga B a ter a mesma avaliação. O antigo `Citizen.relationships` continua como visão de compatibilidade simétrica; consequências antigas atualizam também o grafo novo. As decisões sociais novas consultam o grafo direcional.

Encontros surgem da presença real, disponibilidade, contexto, personalidade e relações. Tarefas regionais usam o índice espacial; não promovem todos os participantes ao cérebro individual. Os limites padrão dos encontros deste motor são três por cidadão/dia, intervalo mínimo de 180 minutos, raio de 80 m e até 32 contactos para novas oportunidades autónomas. Consequências de interações já existentes podem atualizar contactos pela API comum sem apagar vínculos para cumprir uma quota.

`facts` regista a verdade estruturada; `knowledge` regista uma informação recebida e a sua fonte; `beliefs` contém a afirmação acreditada e confiança. Uma distorção modifica o relato recebido, preservando a afirmação objetiva. Factos privados/secretos não entram na transmissão pública. Cada encontro transmite no máximo um facto, com deduplicação por identidade, limite diário por fonte, até três saltos e até doze transmissões por facto. O RNG dos rumores usa uma stream própria e só avança quando o encontro é aceite.

Empregados podem começar com conhecimento institucional do seu local de trabalho. Esse bootstrap ocorre na criação/atualização explícita, nunca como efeito de carregar novamente um save. Uma visita a um estabelecimento permite descobrir requisitos profissionais. Um mentor realmente qualificado pode transmitir orientação de prática profissional num encontro validado. O validador verifica que a fonte de uma informação recebida a possuía antes da transmissão.

O histórico de um contacto conserva até oito entradas, incluindo a última interação profissional, de ajuda e de conflito quando existentes. Memórias importantes e vínculos formais permanecem preservados. Conhecimento tem capacidade limitada; não há ainda revisão geral de crenças nem esquecimento que permita reciclar essa capacidade. Isso pode limitar a variedade de informação em sessões muito longas.

Vínculos formais suportam irmãos e casamento. Casamento exige consentimento explícito dos dois adultos e rejeita cônjuges simultâneos contraditórios. Não existe geração de genealogias, namoro autónomo, atração ou casamento espontâneo.

## Objetivos e ações

O motor de autonomia seleciona prioridades por utilidade e conserva planos curtos, até quatro ações. Há objetivos de carreira, aprender serviço, manter um contacto e abastecer a despensa. Necessidades urgentes e ações em curso têm precedência. A população inicial recebe um conjunto esparso de ambições profissionais; a API permite atribuir as mesmas regras aos outros cidadãos.

Um plano profissional pode visitar um local, ler uma exigência real, procurar orientação de alguém próximo, aprender por emprego/prática paga e candidatar-se à função qualificada. Não concede XP para satisfazer o plano. Ações usam emprego, objetos e comércio existentes. Muitos cidadãos gerados já possuem qualificação inicial; nesse caso, o plano reconhece a competência existente. O teste integrado inclui um principiante que precisa efetivamente de trabalhar para aprender.

Objetivos têm prioridade, utilidade, requisitos, progresso, ações, razões, condições de reavaliação e validade opcional. Podem ser suspensos, retomados e cancelados. No máximo 32 tarefas de coorte atendem os cidadãos com objetivos ativos. Planos não são regenerados ao carregar ou trocar de cérebro. A morte suspende os objetivos e mantém as suas referências arquivadas.

```ts
sim.autonomy?.assignGoal(npcId, 'career', { targetId: workplaceId });
sim.autonomy?.inspect(npcId);
sim.social?.inspect(npcId, { offset: 0, limit: 10 });
sim.social?.requestAdvice(learnerId, mentorId, workplaceId);
```

Não há um planeador geral de todas as profissões, sequências arbitrárias, projetos de vida ilimitados ou escola técnica. Os planos atuais são modelos reutilizáveis com pré-requisitos e execução real.

## Compactação segura

`compactSave(snapshot)` é uma transformação pura e opcional. A versão 2 do componente de desenvolvimento conserva recibos processados em blocos de prefixos/sufixos ordenados, com pesquisa exata. Recibos de evidências pendentes permanecem ativos. Nenhum hash probabilístico substitui os IDs; não são apagados XP, marcos, reputação, referências ou tarefas. O arquivo é rejeitado se contagens, ordenação ou duplicações forem inválidas.

```ts
const snapshot = sim.snapshot({ compact: true });
const restored = Simulation.fromSave(snapshot);
```

A compactação só é aplicada se a representação ficar menor. `expandSaveReceipts` permite normalização reversível para auditorias de equivalência. O histórico financeiro, factos sociais, biografias e ocorrências não são apagados nem consolidados automaticamente. Essa parte da compactação permanece pendente; reduzir os recibos não resolve todo o crescimento de saves longos.

## Ecologia e comércio exterior

Há duas espécies declaradas por JSON validado: veado e raposa. Populações regionais têm contagens inteiras, reprodução, mortalidade, habitat, recursos, clima e migração. Transferências entre habitats não criam animais duplicados. Os campos antigos de herbívoros/predadores são projeções do estado ecológico; alterações contraditórias são rejeitadas.

Existem dois tiers coletivos configurados por distância animal própria. Nesta primeira versão partilham as equações ecológicas e influenciam a precisão temporal global; não constituem dois algoritmos comportamentais completos por espécie. Animais individuais, animação, predação espacial e territórios não foram implementados.

O exterior é uma contraparte económica explícita com recursos finitos e dinheiro recebido por transações reais. Mercados podem encomendar farinha/água e exportar contra procura e fundos externos disponíveis. Carga sai da origem na expedição, permanece contabilizada em trânsito e só entra no destino após o tempo de viagem. Pagamento, taxas e reserva de bens são atómicos. A padaria reage ao stock entregue pelas receitas e preços existentes.

Rotas possuem regiões, distância, velocidade e encerramento. Tempestade, fogo, inundação ou encerramento podem atrasar a entrega. Ordens, carga e tarefas sobrevivem ao save/load. O abastecimento instantâneo antigo fica desligado quando o transporte está ativo. Deslocações de cidadãos continuam abstratas e persistentes; não foram acrescentados veículos, trânsito, transporte público ou navegação rodoviária geral.

## Inspector e execução

O inspector social é só leitura: contactos paginados de cinco em cinco, pequeno grafo dos contactos apresentados, fontes de informação, crenças, memórias, vínculos, planos, decisões e custos medidos. Não consome RNG, não avança tempo e não altera tarefas. `?profile=1` ativa os tempos populacionais na sessão; valores não medidos são identificados.

```sh
npm run headless -- --population 300 --minutes 1440 --profile --compact --save artifacts/cidade.save.json
npm run headless -- --load artifacts/legado.save.json --workload phase04 --minutes 0 --save artifacts/atualizado.save.json
npm run inspect -- --load artifacts/cidade.save.json --id npc-00030 --offset 0
npm run profile:population -- --population 3000 --minutes 1440
npm run benchmark:phase04 -- --repetitions 5 --warmups 1
npm run benchmark:compaction -- --workload phase04 --population 300 --minutes 11520
npm run test:phase04-endurance -- --population 300 --days 90
npm run test:social-browser
```

Resultados efetivamente executados, parâmetros e limitações ficam em `artifacts/phases/phase-04`, no `BENCHMARKS.md` e no TXT consolidado. Cenários antigos/otimizados usam o mesmo workload e verificam hashes; a carga expandida é reportada separadamente.
