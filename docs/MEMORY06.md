# Memória e persistência — Fase 06

A Fase 06 amplia a infraestrutura existente. O estado canónico dos cidadãos continua em objetos TypeScript; os três cérebros, o relógio, as decisões e o RNG não dependem da política de I/O. O objetivo desta entrega é reduzir cópias temporárias e permitir acesso seletivo seguro, com limites observáveis. Não é uma simulação inteira executada sobre cidadãos paginados.

## O que está operacional

| Componente | Estado | Limite de implementação |
| --- | --- | --- |
| `MemoryBudgetManager` | IMPLEMENTADO / TESTADO | Admissão de I/O por estimativa declarada, concorrência, fila e caches registados; não limita RSS/V8. |
| Arquivo financeiro frio | IMPLEMENTADO / TESTADO | Mantém todas as transações, contas e recibos; reconstrói a ordem original por ordinais. |
| Biografias mornas | IMPLEMENTADO / TESTADO | Apenas texto biográfico de falecidos sem consequências pendentes; identidade e vínculos permanecem residentes. |
| Exportação JSON portátil | IMPLEMENTADO / TESTADO | Reconstrói campos arquivados diretamente no stream; sem clone mundial nem array completo do ledger. |
| Checkpoint e journal com arquivos | IMPLEMENTADO / TESTADO | Copiam as dependências para o adaptador de destino antes da ativação; verificam-nas antes de restaurar o runtime. |
| Leitura seletiva de checkpoint | IMPLEMENTADO / TESTADO | Consulta um caminho num commit estável; não ativa uma cidade parcialmente carregada. |
| Representação SoA / cópia seletiva | PROTÓTIPOS MEDIDOS | Integração no runtime REJEITADA nesta fase; razões e medições abaixo. |
| Cidadãos ativos inteiramente paginados | PENDENTE | Decisões normais ainda consultam o estado residente. |

As evidências executadas encontram-se em `artifacts/phases/phase-06/`; os números de fases anteriores permanecem históricos.

## Orçamento operacional

`new MemoryBudgetManager({ maxBytes, maxConcurrent, maxQueued })` admite operações com `run({ id, estimatedBytes, signal }, operation)` ou fornece uma lease com `acquire`. A lease é libertada em `finally`; a libertação repetida é inócua. Uma operação maior que o orçamento falha antes de iniciar; a fila FIFO tem limite próprio e suporta cancelamento. Abortar uma operação já ativa não liberta prematuramente a sua reserva: a operação tem de terminar primeiro.

Caches derivados podem ser registados com `registerCache({ id, bytes, clear })`. Quando falta capacidade, o gestor tenta libertá-los antes da admissão. Não remove estado canónico, conhecimentos, objetivos, recibos nem consequências pendentes. `inspect()` devolve métricas destacadas do estado, incluindo reservas, fila, picos, cancelamentos e bytes efetivamente recuperados dos caches. A consulta não consome RNG nem agenda decisões.

`Simulation.memory` usa essa infraestrutura nos caminhos assíncronos de checkpoint, journal, arquivo e exportação. O orçamento predefinido é 1 GiB de estimativas temporárias, configurável sem alterar as regras do mundo. Uma instância serializa as suas operações de persistência (`maxConcurrent: 1`). O primeiro pedido pausa o mundo sincronamente, antes da primeira espera assíncrona; pedidos seguintes podem entrar na fila e o mundo permanece pausado até ela terminar. Avanço temporal, ações e resolução de comandos são bloqueados durante esse período. Persistir dentro de um callback de simulação ou entrega de eventos é recusado. Depois de um erro, a reserva é libertada; a pausa termina quando já não existem pedidos pendentes.

O limite contabiliza estimativas declaradas de memória temporária e caches registados. `heapUsed`, `heapTotal`, RSS, buffers do adaptador, páginas do sistema operativo, overhead de validação e comportamento do GC são grandezas diferentes. O gestor não controla o heap do V8 nem constitui um teto de RAM do processo. Estimativas conservadoras podem recusar uma operação que, naquele estado concreto, usaria menos memória. O `snapshot()` síncrono legado continua a criar uma cópia integral; para cargas grandes devem preferir-se checkpoint e exportação em stream.

## Classes de dados

O estado quente inclui saldos, stocks, identidades, atividades, viagens, objetivos, relações e todas as consequências por resolver. Estes dados não são expulsos pela política de memória.

O arquivo financeiro frio contém páginas imutáveis verificadas por hash. Saldos e recibos de deduplicação continuam canónicos. A identidade de cada transação e a sua posição no ledger são preservadas; transações do jogador continuam residentes para as regras existentes que as consultam. A transferência para armazenamento não gera dinheiro, não repete pagamentos e não avança o identificador global.

O arquivo morno adicional contém exclusivamente `CitizenArchive.biography` de falecidos sem `pendingConsequences`. Nome, idade, datas, causa da morte, profissão, relações e consequências permanecem no arquivo canónico. O texto é escrito e lido de volta com verificação antes de o resolvedor aceitar a mudança de representação. Uma escrita falhada ou um plano obsoleto deixa o texto quente intacto. O plano é uma capacidade privada, não pode ser forjado, reutilizado ou aplicado a outro mundo.

Biografias pequenas podem permanecer quentes (`minBytes`, por omissão 1024). O arquivo não oculta perdas de memória social ativa: conhecimentos, objetivos, memórias relevantes de cidadãos vivos e consequências pendentes não entram nesta classe. O estado morno guarda referências, contagens, limites de página e o high-water mark de IDs. Páginas e valores hidratados têm limites configuráveis. A leitura de uma biografia devolve dados separados; a alteração pelo inspector não modifica o mundo nem o cache.

Dados derivados são caches de bytes, índices espaciais ou mapas de consulta reconstruíveis. Nenhum cache é uma segunda fonte de verdade. Biografias e transações arquivadas continuam a ser dados canónicos persistentes, mesmo estando fora do heap operacional.

## APIs e caminhos de recuperação

```ts
const simulation = createSimulation({
  workload: 'phase06',
  population: 300,
  memoryBudget: { maxBytes: 256 * 1024 * 1024, maxQueued: 16 },
});

await simulation.useHistoryStore(historyStore);
await simulation.useWarmArchiveStore(warmStore);
await simulation.archiveHistory({ keepRecent: 512 });
await simulation.archiveWarmData({ minBytes: 1024 });

await simulation.checkpoint(checkpoints, 'bay');
const resumed = await Simulation.fromCheckpoint(checkpoints, 'bay');

await simulation.exportSave(sink, { chunkBytes: 16384, signal });
```

Os adaptadores de arquivo têm de estar disponíveis antes de ler os seus dados. `snapshot()` e a serialização portátil síncrona recusam referências externas não hidratadas. `snapshotAsync()` produz deliberadamente uma cópia portátil completa; pode consumir muita memória. `fromSave()` aceita saves portáteis e recusa referências frias/mornas soltas. `fromCheckpoint()` e `fromJournal()` verificam as dependências externas antes de construir uma simulação utilizável.

Checkpoint e journal transportam tanto páginas financeiras como biográficas ao mudar de adaptador. Os formatos existentes são mantidos: metadados opcionais e versionados identificam cada arquivo. Saves antigos não recebem arquivos nem novos módulos económicos por simples carregamento; a promoção de workload é explícita. Uma transformação de representação não altera revisão lógica, relógio, eventos de gameplay, IDs, tarefas ou RNG.

## Exportação realmente incremental

`writePortableSave(snapshotView, sink, { history, warm, chunkBytes, signal })` emite JSON completo na mesma ordem do serializador nativo. Omite apenas os índices de armazenamento `coldHistory` e `warmArchive`, substituindo os seus campos pelos valores completos. O ledger é percorrido em janelas de ordinais, com no máximo uma página descodificada e uma janela de registos, além do índice de metadados. Não é criado um array com todas as transações. A biografia é copiada dos segmentos verificados diretamente para o stream.

O escritor aguarda cada `sink.write()` antes de continuar e respeita cancelamento. Verifica a época do mundo entre esperas; alterações concorrentes recusam a exportação. Os buffers de saída respeitam `chunkBytes`. Erros chamam `sink.abort()`, sem indicar sucesso nem fechar um save incompleto. O consumidor tem de proporcionar a sua própria semântica de publicação: `writePortableFile()` usa ficheiro temporário e rename atómico em Node, preservando o ficheiro anterior após falha ou cancelamento. Um sink arbitrário pode ter recebido bytes parciais antes do erro.

`ColdHistoryStore.streamTransactions()` não faz uma cópia do tail quente por janela; metadados de segmentos podem ser ordenados para reconstruir a ordem após vários arquivamentos. Inspeção paginada e exportação são operações distintas. As páginas são verificadas por hash, lacunas e sobreposições são recusadas, e os registos entregues não expõem referências mutáveis do mundo.

Cada transação destacada que cabe num buffer é codificada com `encodeJsonBounded`, evitando reservar um scratch buffer de 16 KiB para cada DTO pequeno. Uma transação maior que o limite, incluindo razões longas ou limites de chunk pequenos, regressa ao escritor incremental. Este ajuste não altera a ordem ou os valores do ledger.

## Hidratação seletiva

`CheckpointStore.readPath(slot, path, { commitId?, signal? })` devolve `{ commitId, epoch, value }` ou `undefined`. Exemplo: `['world', 'citizens', citizenId]`. A consulta escolhe um commit consistente e lê as páginas necessárias ao caminho, verificando os hashes selecionados. Pode ler páginas irmãs para localizar uma chave no formato existente; não exige um novo índice persistente por cidadão.

O valor é destacado e a consulta não altera relógio, scheduler ou RNG. Selecionar uma subárvore grande ainda pode carregar essa subárvore inteira. O método não valida dados irmãos não lidos nem todas as dependências externas de um mundo; a ativação de runtime continua a usar a recuperação completa validada. Um campo biográfico arquivado apresenta a sua representação armazenada até à leitura explícita pelo adaptador morno.

## Experimentos que não foram integrados

`NumericCitizenStore` usa `Float64Array`, IDs estáveis e estados distintos para morte, saída, regresso e remoção. O protótipo testa crescimento e compactação sem reutilizar a identidade de um cidadão. Não mantém um espelho permanente dos cidadãos do runtime.

O ensaio isolado mais recente, `optimizations/soa-lifecycle-v2.json`, realizou cinco repetições por população entre 100 e 10.000, com hashes finais equivalentes. Para 3.000 registos e 1.000 iterações, a mediana de atualização foi 10,780 ms com objetos e 16,331 ms com SoA; o ciclo de vida custou 1,216 e 4,441 ms, e a materialização 3,558 e 5,518 ms. Os 231.000 bytes de buffers Float64 excluem mapas de IDs, strings, slots e objetos JavaScript. São medições numéricas sintéticas, não resultados da cidade completa. A vantagem não se demonstrou no alvo central e não justifica converter o estado canónico nesta fase.

O helper de cópia seletiva partilha apenas ramos já comprovadamente congelados em profundidade. Ramos mutáveis e patches continuam destacados; o helper não congela o input. Em `optimizations/citizen-cow.json`, cinco repetições de 10.000 cópias de cidadãos com 32 memórias de stress produziram medianas de 472,646 ms para deep clone e 604,427 ms para a alternativa conservadora. O cenário artificial com ramos previamente congelados chegou a 96,950 ms, mais 29,367 ms de preparação; o runtime não oferece hoje essa política de imutabilidade. A integração foi rejeitada, preservando o isolamento do resolvedor. Não se apresenta este microbenchmark como aceleração da simulação.

## Medição do escritor incremental

O relatório [stream-save.json](../artifacts/phases/phase-06/optimizations/stream-save.json) conserva cinco processos independentes por implementação, com um percurso completo de aquecimento por processo. A fixture de 72.923.118 bytes representa o mesmo save de 3.000 cidadãos após 15 dias no workload `phase04`, gerado com a referência congelada `610913c`. Todos os dez hashes de saída coincidiram com `371f78cbd00c79c341c74001d92ef92272e45d613411e601930cc97273cf6bb1`.

| Serialização em chunks + consumo SHA-256 | Referência | Escritor otimizado |
| --- | ---: | ---: |
| Mediana | 12.467,988 ms | 4.112,169 ms |
| Mínimo–máximo | 11.879,253–14.774,230 ms | 3.424,424–4.552,166 ms |
| Maior RSS do processo observado | 617.910.272 bytes | 633.835.520 bytes |

Esta comparação mede o fastpath nativo de subárvores pequenas no `jsonChunks`. Não inclui parsing, validação, gravação em disco, checkpoint ou processamento populacional. O RSS máximo inclui parsing e aquecimento; aumentou nesta execução, por isso o ganho de tempo não é apresentado como redução medida de RAM. Valores de GC iguais a zero significam que o observador não registou entradas naquela janela, não que se tenha demonstrado ausência de recolha. O fastpath por transação fria descrito acima é posterior a esta medição e não herda os seus números.

## Verificação

`tests/memory-budget06.test.ts`, `tests/warm06.test.ts`, `tests/portable06.test.ts` e `tests/runtime-memory06.test.ts` cobrem fila real, backpressure, cancelamento, recuperação de reservas, cache real, proibição de mutações durante I/O, planos obsoletos, dependências em falta/corrompidas, high-water IDs e equivalência exata de JSON. Os testes de runtime percorrem checkpoint em outro adaptador, journal, exportação portátil e continuação pelo scheduler real. A simulação arquivada e a totalmente quente recebem as mesmas ações e conservam os mesmos resultados futuros.

As medições completas de memória e resistência devem ser lidas nas evidências da fase. Reduzir o heap operacional não prova redução de RSS, e uma exportação sem cópia mundial não remove o custo dos dados que a engine ainda mantém residentes.
