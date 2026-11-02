# Complemento da Fase 05

Este complemento conclui a admissão de adultos, o journal de estado confirmado e a descarga operacional do histórico financeiro. Não altera os arquivos das fases 01–05 nem cria uma Fase 06. O protótipo gráfico e o workload padrão `phase04` mantêm-se.

## Novos cidadãos adultos

`simulation.demography.admit(homeId, workplaceId, capitalCents?)` gera uma identidade procedural com os mesmos componentes dos outros cidadãos. O resolvedor valida idade ≥18, identidade/conta exclusivas, alojamento, vaga financiada, capital exterior e reservas antes de confirmar qualquer alteração. Dinheiro sai da conta exterior existente; o novo inventário começa vazio. Não se concedem bens ou saldo novo ao mundo.

A viagem inbound tem prazo e tarifa. Habitação e emprego ficam reservados; outras contratações não podem ocupar essa vaga. Na chegada, os motores populacional, social, de objetivos e de desenvolvimento incluem o cidadão sem o reconstruir. Morte durante a viagem cancela a chegada e liberta reservas; se a empresa fechar, o adulto chega alojado e desempregado, conservando o acontecimento.

Mundos `phase05` novos têm uma política automática limitada por condições reais. Saves anteriores sem essa política preservam o comportamento antigo. Ativar ou configurar através do resolvedor:

```ts
simulation.demography!.configureImmigration({
  enabled: true, maxPerReview: 1, capitalCents: 20_000, attraction: 65,
});
```

A política aplica-se às revisões demográficas. Sem alojamento, trabalho adequado ou fundos exteriores suficientes, não há admissão. Novos IDs e a ordem canónica das coortes são persistentes, incluindo os índices de competências e objetivos.

## Journal durável

```ts
const checkpoints = new CheckpointStore(adapter, digest);
const journal = new JournalStore(checkpoints, digest, { checkpointEvery: 64 });
await simulation.initializeJournal(journal, 'city');
simulation.advance(60, { interruptible: false });
await simulation.commitJournal(journal, 'city', 'turn:1');
const restored = await Simulation.fromJournal(journal, 'city');
```

O journal guarda deltas estruturais do estado canónico confirmado em fronteiras de execução. Cada registo tem versão, sequência, ID de transação, hashes de encadeamento e estado anterior/seguinte. Os deltas apontam para páginas imutáveis; a recuperação aplica-os uma vez e reconstrói mundo, RNG e scheduler sem executar novamente escolhas ou eventos. Não é um WAL de cada comando interno nem uma cópia dos eventos informativos do Event Bus.

IDs repetidos com o mesmo conteúdo são idempotentes; reutilizar um ID com outro conteúdo falha. O índice paginado de recibos permanece exato após consolidação. A ativação usa CAS; escritas incompletas não substituem a última fronteira confirmada. A consolidação automática limita a cadeia ativa, mas não apaga blobs antigos: recolha física segura permanece uma extensão futura.

`initializeJournal`, `commitJournal`, `checkpoint`, `archiveHistory` e `snapshotAsync` recusam captura durante avanço ou despacho de eventos e bloqueiam comandos durante I/O. A falha antes do commit conserva a fronteira durável anterior; o chamador pode repetir a persistência do mesmo estado/ID. Ainda é necessário percorrer o estado para descobrir páginas alteradas. Não se promete latência constante nem gravação durável após cada comando que o chamador não confirmou.

## Histórico financeiro fora da RAM

```ts
await simulation.useHistoryStore(new ColdHistoryStore(adapter, digest, { cacheBytes: 16384 }));
await simulation.archiveHistory({ keepRecent: 256 });
const page = await simulation.history!.page({ offset: 0, limit: 100 });
const portable = await simulation.snapshotAsync();
```

As transações financeiras antigas de NPCs são escritas em páginas verificadas antes de o resolvedor retirar os objetos do array operacional. Os ordinais preservam a ordem completa; IDs e `nextIdFloor` impedem regressão do contador. Contas, contratos, dívidas, recibos de efeitos e consequências permanecem ativos. Todas as transações que envolvem o jogador ficam disponíveis para os desafios existentes.

`world.transactions` passa a representar a parte ativa quando existe `world.coldHistory`. Consultas completas usam a API assíncrona paginada; a cache tem um orçamento explícito. A transformação de representação não incrementa revisão, RNG, IDs ou tempo e não dispara decisões. Não há I/O por decisão normal de um NPC.

Checkpoints e journals conservam referências e copiam dependências se o adaptador de destino for outro. Carregar valida o conteúdo frio antes de ativar a engine. `Simulation.fromSave` recusa saves com referências externas sem adaptador; `snapshot()`/`createSave()`/`serializeSave()` recusam a exportação incompleta. `snapshotAsync()` hidrata um save JSON portátil e destacado, com o custo de memória dessa exportação completa. `fromCheckpoint` e `fromJournal` associam automaticamente o armazenamento adequado.

A descarga implementada é financeira. Conhecimento, relações, objetivos, evidências necessárias, biografias e outros dados operacionais continuam em memória. Não se declara uma simulação integralmente paginada. A validação de integridade pode criar índices temporários de IDs; buffers limitados não certificam um pico RSS constante.

## CLI executável

```sh
npm run headless -- --workload phase05 --population 300 --minutes 4320 --batch-minutes 720 --journal-store artifacts/city-journal --archive-history --keep-recent 64
npm run headless -- --load-journal artifacts/city-journal --journal-store artifacts/city-journal --minutes 1440 --archive-history --save artifacts/city-portable.save.json
```

Cada lote conclui decisões, arquiva o histórico solicitado e confirma o journal. A CLI separa tempo de simulação e de persistência. `--transaction-id` é um prefixo por lote; IDs incompatíveis são recusados. `--cold-store` permite outro adaptador de histórico. `--checkpoint-store`/`--load-checkpoint` continuam disponíveis e podem apontar para diretórios diferentes.

Quando há dados frios, o hash e os bytes operacionais da CLI incluem referências externas; o campo `persistence.representation` identifica isso. O ficheiro pedido com `--save` é sempre completo e hidratado. Não comparar um hash operacional com o hash do JSON portátil como se fossem a mesma representação.

## Validação e desempenho

Os resultados executados e as tentativas ficam em `artifacts/followups/phase05-completion`. Os testes cobrem admissão/rollback/financiamento, reservas, óbito e perda da oferta, continuidade cognitiva prolongada, journal/deduplicação/consolidação/CAS/falhas/corrupção, descarga/hidratação/desafios e uso conjunto. Chromium usa IndexedDB real num documento de teste, sem nova UI.

A escrita dos checkpoints foi otimizada através de contagem limitada antes da serialização de subárvores e UTF-8 sem um buffer por token. Apenas subárvores comprovadamente limitadas usam JSON nativo; mundos inteiros não são serializados previamente para depois partir. A medição preservou JSON e IDs de manifesto V1, mas o cenário grande teve RSS superior. Todas as variantes, incluindo sondagens desfavoráveis, permanecem nos relatórios. Ver BENCHMARKS.md para números e condições; não se promete melhoria universal de RAM ou desempenho Android.
