# Relatório 5 — Memória e persistência

Estado: **PASSED**. Dias completos confirmados: **60/60**; duração lógica confirmada: 60.0000dias. Fonte: `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`.

6670 amostras diagnósticas de memória recolhidas. RSS máximo dos processos terminados: 5244928000bytes. O save passou de13403060 a370947442bytes; razão27.68. Datas, fases de carga/checkpoint e heap/external/ArrayBuffers estão nos JSONL.

Os valores diários são picos amostrados; maxRSS é lifetime do processo e inclui inicialização, cargas e persistência. O timer de memória depende do event loop e pode perder picos síncronos breves. GC é agregado sem forçar recolha; duração/contagem não demonstram retenção indevida. Estruturas canónicas maiores, buffers e caches devem ser atribuídos por comparação isolada de checkpoints, não apenas RSS.

Journal/arquivo frio: não ativos automaticamente no percurso padrão. Turn Cache e World Cache: não instanciadas com CTS desligado. Relatar estes estados como não ativos; não inventar escritas, bytes ou custos de recuperação. O storage segmentado do runner preserva fronteiras; os bytes de disco incluem blobs partilhados e não equivalem à soma de saves portáteis.

A ferramenta de relatório não hidrata mundos. As provas de restauração intermédia/final precisam de ser consultadas separadamente. Não há alegação de redução de RAM ou sustentabilidade por60dias apenas porque o manifesto contém esse alvo.


## Composição e persistência

Fonte: [persistence-analysis.md](persistence-analysis.md). Métricas e limites originais preservados.


Fonte canónica e configuração mantidas. O ensaio principal completou 60 dias em 5 de novembro. A inspeção dos ficheiros e páginas abaixo foi feita **depois**, em 10 de novembro; os seus tempos e bytes de disco não são retroativamente atribuídos a cada dia.

## Crescimento lógico e contagens verificadas

|Dia|Save portátil bytes|Transações financeiras|Recibos development|Atores development|
|---:|---:|---:|---:|---:|
|0|13403060|5|0|3001|
|10|92266482|195462|465365|3001|
|30|227932365|656296|1517289|3001|
|60|370947442|1007214|3144528|3001|

O save cresce de 13403060 a 370947442 bytes: **27.68 ×**, com aumento líquido 357544382 bytes. A média 5.68 MiB/dia não implica crescimento linear; a série completa consta do JSON e dos 61 hashes diários.

As contagens foram obtidas com `CheckpointStore.readSegment`, cache de leitura 0 e páginas verificadas ≤512 KiB. Foram lidos 558881023 bytes em 27345 páginas selecionadas ao longo dos quatro checkpoints; a maior página tinha 363556 bytes. O processo diagnóstico atingiu RSS 206688256 bytes e nunca materializou World, ledger ou mapa integral de recibos. Não verificou páginas de subárvores não selecionadas; os testes de recuperação integral são evidência separada.

## Atribuição por páginas no dia 60

|Campo|Bytes exclusivos de páginas|Páginas únicas|
|---|---:|---:|
|world.transactions|161229203|3935|
|world.life|161148951|12327|
|world.society|38174173|89|
|world.citizens|5382024|12|
|world.mobility|1610932|10|
|world.$mixed|1379908|7|
|scheduler|1083686|15|
|world.property|954251|14|
|$root.$mixed|503|2|

`world.life.development.receipts` ocupa **157121088 bytes** de páginas, contra 1792639 bytes dos seus atores. Há 3144528 recibos e 3001 atores — três mil NPCs mais o registo do jogador — e não crescimento por duplicação de atores observado nestes mapas. Ledger e recibos somam **85.82%** dos bytes de páginas do snapshot final. Estes são dados canónicos preservados para história/deduplicação; não são caches descartáveis. Não foram removidos durante a auditoria.

Atribuição de páginas não equivale exatamente ao JSON portátil nem ao heap. Páginas mistas no topo foram mantidas como não atribuíveis a um único campo. Todas as versões de manifest incluídas no JSON têm digest e referência à fronteira correspondente.

## Armazenamento físico medido depois do ensaio

Em 10 de novembro de 2026, às 21:08:35 UTC, o store tinha **25392 ficheiros regulares**, 3023528305 bytes lógicos de ficheiros e 3088568320 bytes reportados por `st.blocks*512`, incluindo diretórios. Espaço livre disponível no volume: 21941133312 bytes. `st.blocks` é uma medição do filesystem, não uma certificação de alocação única física do dispositivo.

Há 61 slots e 61 manifests. A união de referências dos 61 checkpoints contém **25270 páginas únicas**, com 2965630384 bytes, correspondendo exatamente ao grupo de blobs encontrado pelo scan. Os manifests ocupam 57893956 bytes. A soma dos tamanhos dos 61 saves portáteis seria 13083895643 bytes; eles **não foram gravados como 61 JSONs completos**. O armazenamento por conteúdo partilha páginas imutáveis. A comparação de formatos não é um benchmark de compressão, nem mede histórico diário de disco.

## Custos e picos

Checkpoints consumiram 36.36 min de parede e 40.55 min de CPU no principal. Hash/exportação: 13.01 min parede e 13.36 min CPU. O custo aumenta com o estado; referências partilhadas economizam disco mas o writer ainda prepara/valida/percorre dados. Não foi alterado o writer.

O pico RSS principal foi 5 001.95 MiB. Em torno do último checkpoint, RSS passou de 4953018368 bytes antes da escrita para 4693282816 depois; heapUsed passou de 1970341600 para 2120758768 bytes. O sample periódico máximo de 5237686272 bytes ocorreu durante a escrita. Isto não mostra liberação imediata ou uma correspondência simples entre heap e RSS. GC e alocações transitórias tornam necessária uma análise de retenção antes de classificar leak.

Journal e arquivo frio não estavam ativos por padrão neste percurso. Turn Cache/World Cache não foram instanciadas com CTS desligado. Logo, entradas, hits/misses ou custos dessas operações são **não medidos/não ativos**, não ganhos obtidos com custo zero.

## Recomendações, sem implementação

- Priorizar custo e pico de persistência antes de aumentar a população ou adicionar sistemas.
- Quantificar recibos confirmados e investigar consolidação/indexação durável segura, mantendo a possibilidade de recusar efeitos repetidos e a compatibilidade dos saves.
- Considerar o arquivo financeiro já existente em cenários controlados; não ativá-lo silenciosamente no baseline nem eliminar contas/história.
- Investigar percursos incrementais por journal/checkpoint e cadência de snapshots, mantendo indicadores/hashes diários e recuperação comprovada.
- Usar perfis de heap/native e estados isolados para separar dados necessários, índices duplicados, alocações temporárias e retenção do runtime. Não há prova suficiente para afirmar fuga geral.

As métricas físicas diárias antes desta recolha permanecem **não medidas**. Todos os resultados e limitações estruturados estão em `persistence-analysis.json` e `storage-footprint-current.jsonl`.


## Recuperação e separação dos custos

- [prefix-equivalence.json](prefix-equivalence.json): **PASSED** — 31 fronteiras históricas0–30, incluindo RNG e scheduler.
- [final60-readback.json](final60-readback.json): **PASSED** — Restauração integral do fim60, sem avanço.
- [recovery-10-to-11.json](recovery-10-to-11.json): **PASSED** — Checkpoint10 +24avanços de60min, comparação integral com11.
- [recovery-50-to-51.json](recovery-50-to-51.json): **PASSED** — Checkpoint50 +24avanços de60min, amostragem CPU separada.

O readback final executa carga, validação, duas exportações completas e diagnóstico alimentar: o seu tempo total não é latência isolada de load. Os replays especificam essas fases separadamente. Main e complementos pertencem aos epochs e configurações declarados; não se combinam picos de vários mundos como se fossem RAM de um único processo.

Os streams originais podem ser distribuídos como .jsonl.gz, com digests preservados pelo índice de dados brutos. O coletor descomprime em fluxo e filtra a cadeia confirmada. O relatório não inclui cópias integrais de saves no changelog nem presume que apagar caches apaga história canónica.
