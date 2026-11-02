# Memória e persistência — Fase 05

Os números desta página pertencem à entrega inicial da Fase 05. O complemento tem resultados próprios em BENCHMARKS.md e docs/PHASE05_COMPLETION.md; as evidências originais não foram alteradas.

O profiling distingue dados canónicos, cópias transitórias de persistência e custo da própria ferramenta. O objetivo é conservar as mesmas decisões e consequências com menos cópias, sem eliminar histórico ou reduzir a frequência dos cérebros.

## Ferramentas executáveis

```sh
npx tsx tools/memory/worker.ts --population 300 --days 8 --workload phase04 --mode legacy --output artifacts/memory-legacy.json
npx tsx tools/memory/worker.ts --population 300 --days 8 --workload phase04 --mode stream --output artifacts/memory-stream.json
npx tsx tools/memory/worker.ts --population 300 --days 8 --workload phase04 --mode segmented --output artifacts/memory-segmented.json
npx tsx tools/memory/worker.ts --population 3000 --days 0 --operation generation --output artifacts/memory-generation.json
npx tsx tools/memory/compare.ts --reference /caminho/referencia --repository /caminho/candidato --repetitions 5 --warmups 1 --output artifacts/memory-comparison.json
```

`compare.ts` copia apenas os helpers de diagnóstico para a referência. Os ficheiros antigos da engine permanecem intactos. Cada amostra executa num processo independente; a ordem das variantes alterna. Cada processo aquece um mundo separado de 100 habitantes durante 240 minutos, e a amostra adicional de aquecimento de cada cenário fica preservada fora das medianas. Não há aumento do heap nem GC forçado nessa comparação.

A referência usada nesta fase é o commit `3358beb`. A cópia candidata foi congelada antes de medir, porque a edição concorrente de um catálogo e do seu schema interrompeu a primeira tentativa. Essa falha foi preservada em `memory-comparison.json` e nos respetivos logs. `memory-candidate-source.json` identifica todos os ficheiros congelados; `sourceFingerprints` regista os caminhos críticos de persistência. Um candidato sem `.git` declara o commit indisponível como `null`.

## O que é medido

`MemorySampler` recolhe `heapUsed`, `heapTotal`, RSS, `external`, `arrayBuffers`, estatísticas do V8, espaços da heap e eventos GC. Regista antes/depois de cada operação e por hora lógica durante a simulação, além de um timer de 20 ms e do pico RSS do processo fornecido pelo sistema operativo.

Um timer JavaScript não pode observar o interior de uma chamada síncrona que bloqueia o event loop. Por isso o máximo amostrado de heap é um limite inferior, não um pico exato garantido. O máximo RSS do processo complementa essas amostras, mas inclui módulos, aquecimento, runtime, buffers nativos, fragmentação e verificação. O crescimento de RSS isolado não prova um leak. O observador GC mede durações publicadas pelo runtime; não fornece contagem de alocações.

A criação completa da engine é uma chamada pública única. A ferramenta mede população/mapa separadamente em `--operation generation` e a criação efetiva do runtime noutro processo. Não apresenta a diferença entre esses dois mundos como uma medição exata de uma etapa interna inacessível. As importações dos módulos ocorrem antes da primeira amostra.

As etapas incluem criação, cada dia simulado, auditoria, snapshot quando necessário, compactação, serialização, escrita, leitura, parse/migração/validação, restauração e libertação de referências. Auditoria de tamanho por subsistema e hashes têm rótulo `tool-only`. O profiler versão 2 calcula o hash de verificação por fluxo, evitando que a própria verificação construa mais uma string do save inteiro. Os primeiros diagnósticos do baseline foram recolhidos pela versão 1, e não são usados como se fossem amostras da comparação repetida versão 2.

## Custos identificados

No diagnóstico inicial de 300 habitantes/oito dias, o JSON tinha 8.165.869 bytes: transações, 2.668.280; sociedade, 2.177.462; recibos, 2.351.762. Com 3.000/um dia, o save tinha 22.132.083 bytes: sociedade, 8.290.238; vida, 6.546.262; cidadãos, 4.265.433; transações, 2.235.234. Estes valores medem a representação UTF-8; não são tamanhos de objetos na heap. Categorias como `life`, `life.development` e `development.receipts` são aninhadas e não podem ser somadas como parcelas independentes.

No código anterior, `createSave` e `parseSave` validavam o mesmo mundo duas vezes mesmo quando a migração de desenvolvimento era um no-op. `Simulation.fromSave` voltava a validar a cópia e o resultado sem alteração. A nova implementação mantém validação de entradas e revalida quando ocorre migração/atualização real; elimina apenas passagens sem alteração. Saves antigos continuam a atravessar os controlos antes/depois da migração.

A compactação anterior mantinha strings completas `before` e `after`, codificava-as em buffers UTF-8 para contar bytes e podia clonar outro mundo se a representação não ficasse menor. A implementação atual usa `core/memory/json-size.ts`, que percorre os dados e calcula a contagem UTF-8 exata sem criar o documento inteiro. Quando a compactação não compensa, repõe apenas a extensão de desenvolvimento na cópia já pertencente à operação. O resultado continua destacado do objeto de entrada.

Os testes do contador verificam Unicode, controlos, pares de surrogate válidos/inválidos, chaves de dados `toJSON`, números, omissões, arrays e saves reais, comparando com a serialização nativa. Hooks de serialização, classes e ciclos são rejeitados, em vez de executar comportamento arbitrário. A contagem não avança RNG nem altera estado.

`CompactionStats.measurementMethod` passou a ser `json-byte-count`. Os campos `beforeSizingMs`/`afterSizingMs` identificam o trabalho atual. Os aliases antigos `beforeSerializationMs`/`afterSerializationMs` são preservados por compatibilidade de consumidores, mas já não medem serialização completa; não devem ser comparados diretamente com as durações antigas de JSON.stringify.

## Caminhos de persistência

- `legacy`: mantém snapshot destacado, string JSON e carregamento compatível. A ferramenta conserva mundo+snapshot durante a gravação para representar o uso normal; liberta-os antes de ler/restaurar.
- `stream`: escreve JSON legado por buffers limitados e backpressure a partir de uma vista quiescente do runtime, evitando snapshot completo e string integral na escrita. O carregamento desse ficheiro ainda usa parse do JSON completo; essa limitação permanece explícita.
- `segmented`: usa `Simulation.checkpoint` e `Simulation.fromCheckpoint`. Páginas limitadas e manifesto transacional conservam uma época consistente. O loader entrega dados de ownership privado ao runtime, evitando outro clone mundial. A amostra inclui uma segunda gravação sem alterações, permitindo medir reutilização dos segmentos sem afirmar que existe um journal de comandos.

Os hashes completos e os tamanhos lógicos devem coincidir entre as variantes de representação quando o workload é o mesmo. Hashes de blobs/manifestos são métricas diferentes do hash do estado integral. A simulação não pode avançar durante a captura assíncrona; os adaptadores recusam alterações de época e conservam o save anterior.

## Limites e técnicas não adotadas

O armazenamento segmentado possui limites explícitos de página, manifesto e cache descartável. Estes são orçamentos de operação, não um gestor preditivo do RSS total do processo. As amostras usam cache de segmentos igual a zero para observar o caminho sem retenção de leitura. Não existe descarte de dados persistentes sob pressão de memória.

Não foi introduzida uma segunda fonte de verdade em TypedArrays ou Float32. Uma conversão SoA de toda a população, interning global ou pools complexos não foi justificada pelas medições disponíveis. O diagnóstico mostra peso considerável de históricos, recibos, relações e cópias de persistência; manter a precisão e reduzir cópias tem prioridade. Não se declarou melhoria de SoA sem medição.

O runtime continua a manter o estado operacional completo em RAM, incluindo históricos. Leitura seletiva de segmentos é uma capacidade de inspeção/armazenamento, não uma implementação automática de hot/warm/cold durante a decisão dos NPCs. A compactação não elimina obrigações, transações nem proveniência. Crescimento de longo prazo e memória Android continuam a exigir trabalho.

Workers não foram introduzidos nesta camada: isolamento pode aumentar memória por duplicação de heaps. Os processos isolados de diagnóstico terminam após cada amostra e não são um novo modelo de execução da simulação.

Resultados numéricos completos e dispersão estão em `artifacts/phases/phase-05/memory-comparison-final.json`; os perfis individuais preservam as amostras e eventos GC. Os resultados do workload económico expandido devem ser lidos separadamente dos workloads legados equivalentes.

## Comparação repetida executada

Cada linha compara o mesmo save completo entre a referência e o candidato congelado, com cinco processos medidos por variante e um aquecimento adicional. O workload é `phase04`; estes números não atribuem à otimização o trabalho económico acrescentado em `phase05`.

| Cenário | RSS máximo do processo, mediana MiB, antes → depois | Variação | Heap amostrado, mediana MiB, antes → depois |
| --- | ---: | ---: | ---: |
| 300 × 8 dias / full | 415.80 → 360.83 | -13.22% | 196.98 → 152.76 |
| 3,000 × 1 dias / full | 694.64 → 645.23 | -7.11% | 362.43 → 374.55 |
| 300 × 8 dias / compaction | 431.33 → 350.27 | -18.79% | 236.40 → 158.08 |

O heap amostrado de 3.000/um dia aumentou apesar do menor máximo RSS. Não se generaliza uma melhoria a todas as métricas. O runtime, GC e as operações de verificação contribuem para as diferenças; mínimos, máximos e todas as amostras permanecem no relatório JSON. Não são intervalos de confiança.

| Cenário completo | Snapshot ms, antes → depois | Parse/migração/validação ms, antes → depois | Restauração ms, antes → depois |
| --- | ---: | ---: | ---: |
| 300 × 8 dias | 157.04 → 109.64 | 108.26 → 67.41 | 166.84 → 95.02 |
| 3,000 × 1 dias | 534.47 → 442.36 | 321.37 → 228.64 | 557.93 → 422.64 |

As 36 execuções, incluindo aquecimentos, preservaram o hash integral e o tamanho lógico esperado. A referência mantém o código rastreado de `3358beb`; helpers de medição copiados não são alterações da engine antiga. A cópia candidata é identificada pelos fingerprints no relatório. A comparação mede esse candidato congelado, não pretende que o seu hash Git seja o do commit final da fase.

## Caminhos novos executados

Os quatro perfis `memory-stream-*`/`memory-segmented-*` do arquivo final passaram com os mesmos hashes e bytes dos saves completos de referência. Cada novo caminho teve uma amostra por cenário, não cinco repetições. Os checkpoints reutilizam páginas, mas a gravação ainda é substancialmente mais lenta que a serialização nativa e não oferece latência constante. O perfil segmentado de 3.000/um dia teve máximos observados de 158.701.480 bytes external e 119.584.807 de ArrayBuffers; buffer individual limitado não significa retenção externa total igual ao limite da cache. CPU, RSS, heap, external e buffers estão discriminados em BENCHMARKS.md e persistence-paths-summary.json.
