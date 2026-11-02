# Persistência segmentada e escrita em fluxo — Fase 05

O formato JSON anterior continua funcional. A nova persistência é uma alternativa operacional e optativa; não altera regras económicas, cérebros, RNG ou o resolvedor.

## Estado real

- **IMPLEMENTADO / TESTADO:** serializador JSON recursivo que entrega buffers limitados e aguarda cada escrita; escrita Node de JSON legado com substituição atómica; checkpoints segmentados, hashes, reutilização de páginas imutáveis e ativação transacional de um manifesto.
- **IMPLEMENTADO / TESTADO:** adaptadores em memória, filesystem Node e IndexedDB; restauração integral da engine, incluindo consequências futuras, sem uma segunda clonagem completa do estado carregado.
- **IMPLEMENTADO / TESTADO:** leitura seletiva de segmentos para inspeção, cache LRU limitada por bytes e reconstrução do estado canónico completo a partir de um único manifesto.
- **IMPLEMENTADO no complemento:** histórico financeiro de NPCs fora da RAM, com consulta/hidratação e preservação dos registos do jogador. Outros dados operacionais continuam ativos; não se faz I/O por decisão normal.
- **IMPLEMENTADO no complemento:** journal de estado confirmado por lote, recibos exatos, consolidação e histórico financeiro frio. Eventos do Event Bus não são tratados como um journal reproduzível. A recolha automática de páginas antigas ou órfãs permanece pendente. Ver PHASE05_COMPLETION.md.

## Utilização

```ts
import { CheckpointStore } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { NodeCheckpointStorage, nodeSha256 } from '../tools/storage';

const store = new CheckpointStore(
  new NodeCheckpointStorage('artifacts/cidade-checkpoint'),
  nodeSha256,
  { maxSegmentBytes: 262144, segmentEntries: 256, cacheBytes: 0 },
);
await simulation.checkpoint(store, 'principal');
const resumed = await Simulation.fromCheckpoint(store, 'principal');
```

No navegador, substituir o adaptador por `new IndexedDbCheckpointStorage('cidade-checkpoints-v1')` e omitir `nodeSha256`: o digest predefinido utiliza Web Crypto. O módulo principal não depende de Node. A base IndexedDB segmentada é separada da base antiga; não executa uma atualização destrutiva das gravações existentes.

`Simulation.checkpoint` bloqueia avanço e alterações pelo resolvedor durante a operação assíncrona. Por padrão cria uma vista controlada do mundo, com snapshots pequenos do scheduler e RNG, sem clonar o mundo inteiro. A opção explícita `compact:true` utiliza o snapshot destacado e a compactação existentes, com o seu custo adicional de cópia; não é o caminho de menor memória. `Simulation.fromCheckpoint` recebe os registos novos e destacados do loader por um caminho interno de ownership; o `fromSave` público continua a proteger o objeto de entrada por cópia.

O uso direto de `CheckpointStore.save(slot, snapshot)` exige que o input permaneça estável durante os `await`. A ferramenta verifica tempo/revisão antes de ativar o checkpoint e recusa uma alteração detetada, preservando a gravação anterior. Essa verificação não substitui exclusão mútua para consumidores que modifiquem objetos à margem do resolvedor. Preferir a API da simulação para uma vista canónica viva ou fornecer um snapshot já destacado.

## Formato e commit

Cada checkpoint tem um manifesto `blackwater-segmented`, versão 1, com época lógica (`time`, `revision`), referência ao checkpoint anterior e árvore de páginas. Os nomes de páginas e manifestos são SHA256 dos bytes. O ponteiro ativo de cada slot identifica exatamente um manifesto completo; nunca se juntam segmentos de épocas diferentes por inferência.

O particionamento é genérico: registos/arrays pequenos ficam numa página; coleções maiores são divididas por entradas e orçamento de bytes; campos grandes são divididos recursivamente. Strings grandes recebem páginas próprias, com reconstrução sem perda de surrogates. A ordem de propriedades necessária à representação JSON e os índices numéricos do JavaScript são preservados. Não se exige que os bytes internos do checkpoint sejam iguais ao JSON antigo; o estado reconstruído e as consequências são equivalentes.

Sequência de gravação:

1. Validar o estado e capturar a época e o ponteiro esperado.
2. Escrever páginas imutáveis, reutilizando conteúdo já existente com o mesmo hash.
3. Escrever o manifesto completo, também imutável e identificado pelo hash.
4. Ativar o novo ID com compare-and-swap do ponteiro anterior.

Uma interrupção anterior ao passo 4 deixa o checkpoint anterior ativo. Uma falha comunicada depois do commit pode deixar o checkpoint novo ativo; ele permanece completo e verificável. Uma repetição não reaplica dinheiro, bens ou efeitos: restaura um estado, não executa um journal. Uma tentativa com ponteiro esperado desatualizado é recusada.

Manifestos, segmentos e conteúdo são validados no carregamento. Ausência, tamanho incorreto, hash incorreto, JSON inválido, chaves duplicadas entre páginas, época contraditória ou estado mundial inválido causam erro explícito. O loader não aceita corrupção silenciosamente nem adivinha quais páginas deveriam pertencer à gravação.

## Orçamentos e memória

Valores predefinidos: página até 256 KiB, até 256 entradas por página, manifesto até 8 MiB e cache até 2 MiB. Os valores são configuráveis e validados. Um manifesto que exceda o orçamento falha de forma controlada antes de trocar o ponteiro. Nenhum dado persistente é apagado para caber no orçamento.

`jsonChunks`, `streamJson` e `writeJsonStream` percorrem a estrutura original. O streamer usa JSON nativo apenas em primitivas limitadas. O encoder de páginas agora permite subárvores comprovadamente limitadas por uma contagem prévia, sem criar JSON do mundo inteiro. `writeJsonStream` aguarda o sink antes de produzir o próximo buffer. Um sink lento aplica backpressure. O buffer de saída é limitado por `chunkBytes` e cada buffer entregue possui ownership independente.

O checkpoint utiliza sondagens limitadas de tamanho e serializa páginas limitadas. Isso reduz o pico de strings/cópias globais; não elimina a leitura/validação do estado completo nem todo o custo de serialização. A reutilização é por conteúdo, com nova verificação de páginas; ainda não existe um mapa transacional de dirty segments que permita saltar toda a travessia.

A descarga fria pode evitar carregar o ledger antigo. O adaptador de memória conserva os bytes de todos os blobs, sendo uma referência para testes. Não representa redução de RAM do armazenamento. Node e IndexedDB armazenam fora do heap operacional; IndexedDB ainda efetua clonagem estruturada por registo limitado, e o carregamento integral aloca o estado canónico completo. A cache guarda bytes validados e pode ser limpa sem alterar decisões ou RNG.

Os resultados medidos de CPU, RAM, snapshot e carga ficam nos relatórios da Fase 05. A existência desta API não é, por si só, uma afirmação de melhoria de desempenho.

Na entrega inicial da Fase 05, no ensaio aprovado de 3.000 habitantes/30 dias, o checkpoint do dia 15 escreveu 4.060 segmentos, com 119.429.008 bytes de páginas e 455.790 de manifesto, em 119.423,17 ms. A restauração desse checkpoint levou 3.610,14 ms. São observações únicas deste cenário, não medianas nem uma comparação direta com JSON de outro tamanho. A gravação ainda percorre muitos objetos e confirma milhares de páginas; a exclusão de comandos dura toda a operação. Esta implementação prioriza consistência e limites de buffers, mas ainda não oferece gravação de baixa latência para uma sessão grande. O estado final do dia 30 tem 211.876.292 bytes lógicos e o maior RSS dos três processos foi 1.934.753.792 bytes. Históricos completos continuam a pesar na RAM e no armazenamento.

## Atomicidade e limites por plataforma

Node escreve blobs imutáveis em ficheiros temporários sincronizados, publica por hard link sem sobrescrever conteúdo e ativa o ponteiro por rename. Um lock por slot impede commits concorrentes. Recuperadores de lock de processo morto também são serializados, evitando apagar o lock de um novo escritor. Um lock de recuperação interrompido pode exigir manutenção explícita sob acesso exclusivo; a leitura do último checkpoint válido continua disponível.

A implementação Node foi testada em filesystem Linux com hard links e rename. Falha de energia, persistência de metadados de diretório, sistemas de ficheiros remotos e semânticas diferentes de rename não recebem uma promessa de durabilidade absoluta. A sincronização de ficheiros e a atomicidade lógica são distintas dessa garantia física.

IndexedDB escreve cada blob numa transação curta e realiza a leitura/compare-and-swap do ponteiro numa única transação, sem awaits externos no seu interior. Uma transação abortada conserva o ponteiro anterior. Não há transação gigante que clone todo o mundo de uma vez.

Páginas incompletas ou não referidas podem permanecer no armazenamento depois de falhas; não são carregadas pelo ponteiro ativo. A recolha futura precisa conservar todos os manifestos que o utilizador pretende manter e suas referências. Esta fase não elimina automaticamente o único save recuperável.

## Verificações executadas

`tests/storage05.test.ts` verifica engine real e continuidade; Unicode e surrogates; backpressure e ausência de leitura antecipada; ownership dos buffers; reutilização de páginas; cinco pontos de falha; CAS desatualizado/concorrente; deriva de época; corrupção; cache limitada; strings grandes; orçamento de manifesto; Node com escrita abortada; recuperação concorrente de lock de processo morto; workloads legados das Fases 03/04 e atualização explícita numa cópia. Os totais e durações efetivamente executados estão no relatório JSON da Fase 05.

O ensaio Chromium `npx tsx tests/storage05-browser.ts` passou sete verificações, num documento vazio, sem carregar a UI do jogo: round-trip e evolução futura de uma engine real; CAS desatualizado; competição entre duas conexões; aborto real de transação IndexedDB; corrupção detetada por hash; inspeção limitada sem alterar a simulação; restauração após recarregar o documento. O primeiro ensaio falhou por um helper `__name` emitido no código de teste pelo TSX; o harness foi corrigido para travessia iterativa e os logs da falha foram preservados. A falha não foi classificada como uma validação aprovada.

Esses testes não substituem ensaios em Android físico nem medição de suspensões do processo no sistema operativo móvel.

O adaptador de navegador usa WebCrypto para os hashes: requer um contexto seguro, como HTTPS ou localhost. A execução Android futura deve fornecer essa origem através do empacotamento ou alojamento adequado. Os testes de Chromium foram locais; não certificam desempenho em hardware Android.
