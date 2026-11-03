# Fase 06 — Memória, produção, propriedades e deslocações

A Fase 06 acrescenta uma extensão explícita ao runtime existente. Não substitui o scheduler, os três cérebros, o resolvedor, o ledger nem a persistência anterior. Não acrescenta interfaces gráficas ou serviços obrigatórios. O workload predefinido continua a ser `phase04`; `phase05` e saves existentes conservam os seus módulos até uma promoção explícita.

```sh
npm ci
npm run headless -- --workload phase06 --population 100 --minutes 4320 --stream
npm run headless -- --workload phase06 --population 300 --minutes 1440 \
  --checkpoint-store artifacts/local-city --archive-history --archive-warm
npm run headless -- --load-checkpoint artifacts/local-city --minutes 1440 \
  --save artifacts/local-city.json --stream
```

Os comandos usam o runtime real. `--workload phase06` ao carregar um save anterior solicita uma promoção numa cópia destacada; o objeto de entrada não é reutilizado como estado mutável. Guardar um checkpoint com referências frias ou mornas copia e verifica as dependências necessárias no adaptador de destino.

## Estado operacional e limites

| Área | Entrega funcional | Limite explícito |
| --- | --- | --- |
| Memória | Orçamento de I/O, fila, backpressure, recuperação de caches e métricas operacionais | Estimativas temporárias, não um teto de RSS nem paginação de toda a simulação |
| Arquivo | Ledger financeiro frio e biografias mornas sem consequências pendentes | Cidadãos vivos, conhecimento, relações, objetivos e dados pendentes permanecem residentes |
| Leitura e exportação | Consulta seletiva de caminhos e JSON portátil incremental completo | Ativar uma simulação ainda carrega o mundo operacional completo |
| Produção multissetorial | Cereal → trigo → farinha; floresta → madeira → materiais; integração com pão existente | Recursos naturais finitos; sem regeneração agrícola/florestal ou cadeias industriais universais |
| Comércio local | Ofertas, procura, preços graduais, compras pagas e carga em trânsito | Mercado abstrato por edifício; sem contratos comerciais avançados ou falência setorial completa |
| Habitação | Proprietários, moradores, contratos residenciais, rendas, dívida, vendas e mudança de casa | Sem hipotecas, despejos, heranças ou formação autónoma de novos agregados |
| Construção | Terrenos finitos, materiais entregues, trabalhadores efetivos, equipamento, orçamento e obras persistentes | Trabalho abstrato do empreiteiro; sem geometria visual ou física de equipamento |
| Mobilidade | Grafo regional, tempo e custo de viagem, capacidade, atrasos e chegadas persistentes | Deslocação abstrata; sem veículos físicos, horários de autocarros ou rotas rodoviárias detalhadas |
| Experimentos numéricos | SoA e cópia seletiva executáveis, testes e medições | Protótipos; integração recusada porque os dados atuais não demonstraram benefício |

`IMPLEMENTADO` refere-se às operações descritas nesta tabela. Não significa que toda a visão de longo prazo de cada motor esteja concluída. Os testes finais, benchmarks e ensaios de resistência pertencem aos relatórios capturados em [artifacts/phases/phase-06](../artifacts/phases/phase-06); estes não devem ser substituídos por resultados históricos.

## Contratos e fluxo

Os novos componentes usam `WorldState.industry`, `WorldState.property` e `WorldState.mobility`, todos opcionais e versionados. Os motores propõem comandos `industry.*`, `property.*` e `mobility.*`; os adapters do resolvedor participam na mesma transação que os pagamentos, stocks, cidadãos, empregos e edifícios. Uma proposta rejeitada não pode deixar pagamentos ou reservas parciais.

Na criação ou promoção de `phase06`, a ordem é economia existente → mobilidade → indústria → propriedades. A inicialização regista recursos e equipamento finitos e transfere o capital inicial da tesouraria existente. Recarregar o save não repete essa dotação. Durante a execução, instalações industriais contratam adultos disponíveis através dos mesmos contratos e rotinas usados pelos restantes empregos.

O relógio e o scheduler existentes comandam revisões, preparação de taxas produtivas, chegadas e progresso de obras. Uma taxa produtiva tem trabalhadores, inputs e uma janela de validade preparados num instante concreto. As consequências são aplicadas apenas pelo tempo efetivamente decorrido nessa janela. Um input que chega depois não cria trabalho retroativo. Mudanças relevantes acordam os componentes através do event bus.

## Duas cadeias com recursos físicos

A cooperativa de cereal começa com uma reserva finita de `standing-grain`. Trabalho e equipamento convertem-na em `wheat`. O moinho compra esse trigo, paga a contraparte e aguarda a sua chegada para produzir `flour`. As padarias usam o sistema alimentar existente para converter farinha em pão consumível. No workload novo, a reposição exterior automática de farinha e pão deixa de contornar a cadeia local; encomendas exteriores já existentes e operações explícitas continuam a pertencer ao motor exterior existente.

A exploração florestal converte `standing-timber` em `raw-timber`; a oficina compra e transforma a madeira em `building-material`. O empreiteiro paga materiais reais e aguarda a carga, reservando-os uma única vez para a obra. A obra só progride com trabalhadores vivos, residentes, presentes numa atividade de construção válida, equipamento e fundos do investidor. O clima no local pode interromper o progresso. Conclusão, cancelamento e falha preservam os custos já pagos e o destino dos materiais.

Os auditores contabilizam inventários, carga exterior e regional, transformações registadas, materiais reservados e incorporados. O exterior continua a ser uma contraparte explícita; as novas entregas locais não duplicam o cargo do `TransportState` anterior.

## Propriedades e investimento

O proprietário é `Building.ownerId`; residência, contrato de arrendamento e emprego têm papéis diferentes. Uma reavaliação de preço não altera dinheiro. A renda é uma transferência do inquilino para o proprietário atual; falta de saldo gera dívida persistente. Morrer, emigrar ou mudar de casa não apaga essa dívida. Capacidade habitacional conta moradores, jogador e camas reservadas para imigração, incluindo alterações na mesma proposta.

A despesa `rent:*` do jogador continua a ser a autoridade do seu contrato anterior. O novo contrato correspondente aponta para essa despesa e não cobra uma segunda renda. A mudança desse jogador pelo módulo novo permanece recusada até existir uma liquidação compatível do contrato legado.

O motor de propriedades considera pressão habitacional real e oportunidades produtivas. Pode reservar um terreno e iniciar uma residência ou ampliar instalações existentes. O orçamento é um limite de despesa numa conta real, não um segundo saldo de escrow. A ativação de uma expansão industrial exige uma obra concluída correspondente e um recibo idempotente. Contratos de trabalhadores sem nova obra podem ser libertados pelo serviço de emprego existente, com a liquidação habitual dos salários.

## Mobilidade e continuidade

As viagens de pessoas são persistentes e indexadas por cidadão; as remessas locais têm identidade própria, mercadoria e ETA. O início da viagem reserva capacidade e paga a tarifa real. O progresso atualiza a posição através do resolvedor; a chegada antes do ETA ou uma entrega duplicada é recusada. Encerramentos e clima podem atrasar a mesma viagem sem criar outra cópia da pessoa ou da carga.

Um cidadão em trânsito não pode utilizar objetos ou trabalhar no destino. Rotinas populacionais e deslocações do planeador autónomo usam a mobilidade nova apenas quando ela existe, mantendo as ações e os cérebros anteriores nos restantes workloads. O LOD cognitivo não controla a existência da viagem. Morte interrompe a viagem ativa e liberta a capacidade; não recria a rotina do falecido.

## Verificação e reprodução

Os testes novos incluem produção e entregas autónomas, rendas e construção, rollback e conservação, partidas e chegadas, compactação de representação, dependências externas, cópias destacadas e continuação após save/load. `tests/phase06-urban.integration.test.ts` percorre o runtime integrado; os cenários de `tools/benchmark/phase06-scenarios.ts` alteram oportunidades iniciais e deixam as regras normais produzir os resultados.

```sh
npm run typecheck
npm test
npm run validate:content
npm run build
npm run benchmark:phase06 -- --repetitions 5 --warmups 1
npm run test:phase06-endurance -- --population 300 --days 30
```

Comparações de otimização usam o mesmo save, seed, período, comandos e workload. A referência anterior e o runtime novo com workload anterior são comparados separadamente da carga expandida da Fase 06. Resultados de serialização incremental não são apresentados como aceleração de população ou checkpoint. Todas as amostras e limitações devem permanecer nos relatórios, incluindo regressões e resultados desfavoráveis.

Os detalhes de memória, formatos, hidratação e experimentos rejeitados estão em [MEMORY06.md](MEMORY06.md). Os contratos de imóveis e as suas limitações estão em [property/README.md](../packages/core/src/property/README.md).

## Expansão ainda necessária

O equilíbrio económico de longa duração e a capacidade de sustentar 3.000 habitantes exigem as medições de resistência desta fase e ajustes posteriores baseados nesses resultados. A existência de produção funcional não prova equilíbrio permanente de salários, rendas, alimentos ou recursos naturais. As populações de stress não constituem uma promessa de desempenho em Android.

Educação adicional, infraestruturas municipais, tesouraria pública expandida, saúde e impacto ambiental das novas indústrias não foram adicionados por esta entrega. O sistema existente de fauna permanece separado das reservas industriais finitas. A nova engine ainda não simula cidadãos ativos inteiramente paginados, leasing comercial, crédito hipotecário ou uma rede completa de transporte público.

## Limites observados no fecho

A suite final tem 398 testes em 57 ficheiros. O ensaio inicial de 3.000 cidadãos completou 15 dias e terminou com 2.856 residentes, 2.670 com fome ≥90 no snapshot das 07:00. A resposta alimentar permanece parcial e tem prioridade sobre novas expansões opcionais. O stress de 10.000 excedeu 600 s e não certificou um dia.

A regressão final de propriedade conserva a fila de saves históricos durante a ativação; novas rendas encerradas são canceladas imediatamente. O checkpoint longo de 512 KiB foi restaurado pela API com `CheckpointStore(...,{maxSegmentBytes:524288})`, reproduzindo o hash integral. O CLI usa 256 KiB por omissão. Fontes e capturas individuais distinguem medições anteriores e posteriores às correções.
