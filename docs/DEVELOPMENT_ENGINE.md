# Personalidade, reputação e competências

O desenvolvimento é um sistema da engine, partilhado por jogador, cidadãos manuais e procedurais. Não depende de PixiJS, DOM, animações nem da distância gráfica. Trocar de cérebro conserva os mesmos componentes. A interface apresenta os resultados; as regras vivem em `packages/core/src/development` e `packages/simulation/src/development`.

## Componentes e conteúdo

`WorldState.life` passa a versão 2. A extensão `life.development`, versão 1, contém:

- `actors`: personalidade, competências, antecedentes, marcos e dados legados de cada identidade persistente.
- `reputations`: comunidade → personagem → traço social. As cinco regiões atuais são as comunidades desta versão.
- `pending`: evidências ordenadas ainda por processar; `receipts`: IDs já aceites, incluindo os processados.
- Cursores de sequência e contadores de evidências e alterações.

As regras e definições estão no JSON validado `packages/core/src/development/catalog.json`. IDs são únicos entre categorias. Personalidade (`diligent`, `curious`, `patient`, `outgoing`, `resourceful`, `resilient`, `determined`, `independent`), competências (`service`, `communication`, `study`) e reputação (`reliable`, `well-connected`) têm semânticas diferentes.

`newcomer`, `working-class` e `privileged` são antecedentes, com proveniência; `first-earner` e `self-reliant` são marcos. Não contam como traços de personalidade nem como competências. A criação livre permite escolher zero ou uma personalidade adicional distinta das já impostas pelo cenário. Não permite comprar competências ou reputação pela escolha livre. O cenário de herdeiro pode começar bem relacionado na comunidade inicial; isso não concede a mesma reputação noutras regiões.

## Personalidade

Um traço ativo tem intensidade de 0 a 100. Traços iniciais começam em 50; adquirir uma nova personalidade exige comportamentos de apoio em sete dias lógicos distintos, contados pelo relógio global de minutos. Os dias não precisam de ser consecutivos. Esperar não cria apoio.

Depois da aquisição, apoio reforça a intensidade em 1, no máximo uma vez por dia para cada traço. Contradições voluntárias reduzem 2 e contam no máximo uma vez por dia. A remoção exige simultaneamente intensidade zero e pelo menos 30 dias distintos de contradição. Interrupções por clima, movimento ou sistema não são contradições voluntárias. O mesmo dia pode conter um apoio e uma contradição; repetir o mesmo tipo de evidência nesse dia não multiplica o efeito.

As evidências demonstrativas são concluir trabalho (`diligent`), concluir leitura (`curious`) e concluir uma interação social (`outgoing`). Cancelar trabalho voluntariamente contradiz `diligent`. Os restantes traços têm definições, efeitos e suporte pelas APIs genéricas, mas ainda não possuem todos um produtor autónomo de evidência no cenário.

`getEffectivePersonality(world, actorId)` soma modificadores proporcionais à intensidade sobre a personalidade base e limita cada dimensão a 0..100. Os cérebros consultam esse resultado ao decidir; os valores base continuam preservados. A evolução não é um catálogo completo de psicologia ou de substituições entre traços opostos.

## Reputação social coletiva

Reputação representa o que uma comunidade vê de uma pessoa. Não representa uma crença individual, uma relação pessoal ou uma verdade global. Não altera diretamente afinidade ou confiança dos vínculos existentes.

Cada evidência social exige uma comunidade válida e, no momento de registo, uma instituição local não residencial ou testemunhas vivas, distintas do participante e próximas dele. O participante também deve estar na comunidade. O resolvedor valida a prova espacial; a interpretação semântica do comportamento cabe ao motor que produz a evidência.

`reliable` exige apoio em cinco dias distintos. Concluir trabalho gera apoio institucional do empregador; conversar normalmente não concede fiabilidade. Uma contradição voluntária qualificada pode remover imediatamente o traço ativo. Após a perda, são necessários três novos dias distintos de apoio para o recuperar; o dia da contradição não conta para a recuperação. Não há perda por passagem do tempo, ausência de contacto, tempestade ou interrupção técnica.

Os cérebros usam reputação local como um pequeno modificador na procura de companhia e nas rotinas. Não copia reputações entre regiões nem converte automaticamente o traço coletivo em confiança de cada NPC. `well-connected` existe como estado social inicial e nas APIs, sem ainda um planeador completo de aquisição por rede social.

## Competências e desuso

Cada minuto de prática concluída concede 1 XP. Trabalho treina `service`, leitura treina `study` e interações sociais demonstrativas treinam `communication`. Em ações interrompidas, só os minutos realmente praticados contam. A primeira aquisição ocorre aos 30 XP, no nível 1. O limite é nível 10.

O limiar para o nível `n` é `30 + 100 × (n − 1)²`: nível 2 aos 130 XP e nível 10 aos 8.130 XP. Aprender é permanente. Após sete dias lógicos sem prática há uma tolerância completa; cada dia inteiro adicional sem uso retira 10 XP. Assim, a primeira dedução ocorre ao completar oito dias desde a última prática. O piso de uma competência adquirida é 30 XP, nível 1; o componente e a data de aprendizagem permanecem. Competências ainda não adquiridas não recebem esta perda.

`settleSkill` e `getSkillLevel` são consultas puras: devolvem uma projeção sem modificar o mundo. O scheduler agenda a próxima dedução necessária; uma nova prática liquida primeiro o desuso pendente. A frequência de inspeção não muda a progressão. Falecidos são consultados no instante da morte e deixam a atualização ativa.

`entry-service` admite nível 0 e `qualified-service` exige serviço nível 2. Ambos são funções demonstrativas a 25 cêntimos/minuto, sujeitas a vaga, proximidade e restantes condições do emprego. Perder nível não despede alguém que já tem contrato. Não há ainda promoções, salários diferenciados ou formação técnica completa.

## Fluxo transacional e scheduler

1. O motor de objetos, população ou narrativa conclui uma ação e propõe as consequências junto com `development.record` na mesma transação.
2. O resolvedor valida identidade, definição, relógio, duração e prova social. Um ID de evidência já recebido não volta a produzir progressão.
3. A evidência entra numa fila durável com sequência própria. O log textual de observações não é a fonte de progressão.
4. `CharacterDevelopmentEngine` processa até 128 evidências por lote em FIFO. Consequências e avanço do cursor são aplicados atomicamente pelo resolvedor.
5. Lotes restantes continuam no mesmo instante com os limites do scheduler contra loops. Sem evidência pendente não há tick permanente de desenvolvimento.
6. Coortes estáveis de até 128 personagens partilham tarefas de desuso. A próxima execução é a primeira perda prevista entre as competências elegíveis; coortes sem perda futura não mantêm uma tarefa periódica inútil.

No mesmo instante, conclusões de objetos usam prioridade 60, desenvolvimento 50 e decisões da população 30. Isso permite que uma conclusão agendada atualize o desenvolvimento antes das decisões posteriores desse instante. Evidência gerada por uma decisão da população é processada depois de essa decisão terminar, sem alterar retroativamente a intenção já resolvida.

Cancelar através de `Simulation.cancelAction()` representa uma decisão voluntária do jogador. Integrações que chamem `objects.cancel(actorId, cause)` devem declarar `weather`, `movement` ou `system` quando a causa for involuntária; o valor padrão da API inferior é `system`. O estado mantém a causa para distinguir consequência social de interrupção técnica.

## Consultar e integrar

```ts
const sim = createSimulation({ seed: 'desenvolvimento', population: 100 });
const actorId = sim.world.player.id;

sim.development.inspect(actorId); // personalidade, competências, reputação local e proveniência
sim.development.personality(actorId);
sim.development.skill(actorId, 'study'); // nível efetivo, XP, próximo limiar e desuso
sim.development.reputation(actorId, sim.world.player.position.regionId);

sim.applyForJob(workplaceId, 'qualified-service');
sim.cancelAction(); // cancelamento voluntário da ação atual do jogador
```

`development.record(evidence)` é uma entrada para motores de simulação confiáveis, não uma API de cliente remoto. Deve usar um ID estável por consequência e o relógio atual. Novos produtores devem propor `development.record` junto com a ação que comprova o comportamento, evitando progresso quando a ação principal é rejeitada. O resolvedor continua a ser a autoridade para as alterações.

```sh
npm run headless -- --population 100 --minutes 1440 --scenario worker --save artifacts/cidade.save.json
npm run inspect -- --load artifacts/cidade.save.json --id player
npm run inspect -- --load artifacts/cidade.save.json --id npc-00001
npm run test:development-browser
```

O painel Vida e a inspeção de cidadãos mostram as mesmas categorias para depuração. São instrumentos da engine; não definem a interface final do jogo.

## Migração e compatibilidade

O formato exterior do save continua em `formatVersion: 1`. `parseSave`, criação de snapshot e `Simulation.fromSave` validam os dados antigos e migram a extensão `life` de 1 para 2 numa cópia destacada. Saves originais sem `life` continuam aceites; o runtime faz o bootstrap de vida e depois o de desenvolvimento. Uma versão 2 sem desenvolvimento válido é rejeitada.

A migração preserva tempo, RNG, dinheiro, entidades, ações e tarefas anteriores. Classifica os antigos IDs entre personalidade, reputação local, antecedentes e marcos; conserva fonte e instante de aquisição. IDs desconhecidos vão para `legacyTraits` ou `legacySkills` e não recebem efeitos inventados. As antigas competências NPC `work`/`social`, na escala 0..100, tornam-se serviço/comunicação com nível `1 + floor(valor × 9 / 100)`. Isso preserva diferenças da população anterior, mas não é comparável à curva de XP de um personagem novo. O jogador do cenário trabalhador começa com serviço nível 1; os outros cenários não ganham uma competência inicial implicitamente.

`CharacterProfile.traits`, `Citizen.traits` e `Citizen.skills` mantêm projeções de compatibilidade. Os arrays expõem apenas personalidades ativas; `work` e `social` projetam nível × 10. Não são uma segunda fonte de verdade: novos sistemas devem usar os componentes e seletores de desenvolvimento.

Evidências pendentes, recibos, cursores e tarefas são guardados. Carregar não volta a atribuir um prémio ou a contar o mesmo dia. A compactação do log de apresentação não apaga progressão. A preservação dos recibos aumenta o tamanho do save ao longo do tempo; compactação segura exige um protocolo próprio e ainda não foi implementada.

## Validação e limites

Os testes cobrem regras, fraude por repetição, isolamento regional, interrupções, migração, continuidade entre cérebros, falecidos e retomada determinística. Os resultados efetivamente medidos ficam em [CHANGELOG_E_TESTES.txt](../CHANGELOG_E_TESTES.txt) e [artifacts/phases](../artifacts/phases); os custos de escala são descritos em [BENCHMARKS.md](../BENCHMARKS.md).

O catálogo e os produtores demonstrativos são pequenos. Não há ainda reputação individual, boatos, observação com oclusão, diagnósticos psicológicos, talentos completos, carreira autónoma ou escola técnica. O modelo genérico pode receber novas evidências, mas a existência de uma definição não significa que todos os comportamentos necessários já estejam simulados.
