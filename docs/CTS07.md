# CTS e caches computacionais — Fase 07

O Causal Turn Scheduler é uma otimização **experimental e opcional**, colocada sobre o scheduler existente. Não substitui os três cérebros nem confirma ações antecipadamente. Por omissão a engine continua pelo caminho convencional.

## Trabalho realmente preparado

- Calendários nos próximos instantes de eventos, usados pelo EnvironmentEngine.
- Seleção de contactos sociais, usada pelos cérebros individual e coletivo completo.
- Pontuações e intenções dos cérebros de rotina, quando os seus dados de entrada podem ser projetados sem executar consequências físicas.

O CTS não prevê transações, não resolve antecipadamente conflitos, não executa futuros completos da cidade e não prepara todos os planos do AutonomyEngine. Refeições, salários, viagens e encontros com consequências continuam no scheduler/resolver normais. Uma projeção usa apenas um registo pequeno do cidadão; as coleções do mundo não são clonadas.

Os horizontes são até três **instantes distintos da fila lógica**, não três turnos de duração fixa. Trabalho que depende de uma decisão desconhecida fica para a execução convencional. O limite inicial recomendado é um horizonte enquanto as medições não demonstrarem vantagem para mais.

## Integração técnica

```ts
import { ComputationalCacheSystem } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { NodeComputationalCacheStorage } from '../tools/storage/cache-node';

const caches = new ComputationalCacheSystem(
  new NodeComputationalCacheStorage('/dados/calculos'),
  {
    worldId: 'identidade-persistida-da-linhagem',
    branchId: 'ramo-deste-save',
    schemaVersion: 1,
    rulesVersion: 'identificador-do-build',
    configurationHash: 'hash-da-configuracao-efetiva',
  },
);
const sim = Simulation.fromSave(save, {
  causal: { cache: caches, horizons: 1, maxResidentBytes: 1024 * 1024 },
});

// O anfitrião chama isto durante uma espera; o relógio lógico fica parado.
await sim.prepareCausalTurns({ maxMs: 8, maxOperations: 64 });
sim.advance(30, { interruptible: false });

// Encerramento normal: preservar trabalho reutilizável antes de fechar o storage.
await caches.flush();
sim.dispose();
await caches.close();
```

`worldId` e `branchId` pertencem à gestão de saves do anfitrião: devem permanecer estáveis nas reaberturas e distinguir cópias/ramificações. Não usar apenas o nome ou a seed. Perder estes metadados pode obrigar a reconstruir a cache; não impede carregar o save. O schema canónico e os streams RNG existentes não foram substituídos.

Para navegador existe `IndexedDbComputationalCacheStorage`; para testes/fallback existe `MemoryComputationalCacheStorage`. Não existe dependência de filesystem Node na simulação. Falhas de leitura, incompatibilidade e corrupção tornam a operação um miss, com recálculo convencional. Um adaptador indisponível não pode tornar a cache fonte exclusiva de nenhum dado.

`Simulation.dispose()` é síncrono e não promete terminar escritas assíncronas. A aplicação deve aguardar `flush()`/`close()` no encerramento normal. Um encerramento abrupto pode perder cálculos, preservando o mundo confirmado.

## Causalidade e RNG

As chaves distinguem entradas cognitivas, condições físicas e dados derivados. Uma mudança de stock não comunica automaticamente essa mudança a um cidadão distante. A intenção pode persistir; a compra confirma stock, dinheiro e restantes condições reais no resolvedor. A observação presencial de uma compra falhada pode produzir um facto; a transmissão a terceiros continua dependente dos canais sociais.

As operações atualmente preparadas são puras e não fazem draws RNG. A API de RNG especulativo constrói um stream privado a partir de um snapshot; não substitui nem avança os streams canónicos. O código não promete reutilizar decisões aleatórias arbitrárias que ainda não tenham um contrato de confirmação.

O localizador compacto de entradas não é uma prova de integridade. Cada resultado preparado conserva uma prova exata das entradas, comparada antes de reutilizar. Uma colisão do localizador provoca recálculo, nunca autoriza uma intenção diferente. Os segmentos persistentes têm ainda digest de integridade e identidade/versionamento completos.

## Armazenamento e limites

| Camada | Conteúdo | Pode ser eliminada? |
| --- | --- | --- |
| Save manual | Estado canónico autónomo, scheduler e RNG | Só por decisão de gestão dos saves |
| Journal/checkpoints | Alterações e pontos confirmados | Não é cache computacional |
| Turn Cache | Intenções e cálculos especulativos | Sim, sem alterar o mundo |
| World Cache | Resultados puros reconstruíveis | Sim, sem alterar o mundo |

Os adaptadores usam segmentos e namespaces separados. O adaptador Node acrescenta um subdiretório próprio; o IndexedDB usa uma base separada da persistência dos saves. Existem limites configuráveis de disco por namespace, memória quente, escritas pendentes, tamanho de entrada/segmento, fila e idade. As entradas podem ser limpas por mundo, versão, dependências obsoletas, idade e tamanho. A limpeza não é executada automaticamente a cada encerramento.

As APIs são `getCacheStats`, `getCacheBudget`, `configureCacheBudget`, `clearTurnCache`, `clearWorldCache`, `clearAllComputationalCaches`, `validateCache` e `rebuildCache`. A limpeza integral da sessão inclui também `sim.causal?.clearCache()` para libertar as projeções ainda quentes do CTS. Eliminar apenas ficheiros pode conservar cálculos válidos na RAM até a sessão terminar.

O Memory Budget regista os bytes declarados do CTS e da cache BCCS e pode reclamar estas estruturas. Estes valores não são medições de heap ou limites de RSS. Os ensaios registam separadamente heap, RSS máximo observado, external e ArrayBuffers. A limpeza de cache não implica uma recolha imediata de memória pelo runtime.

## Medir e verificar

```sh
npm run benchmark:cts -- --populations 100,300 --wait-budgets 0,4,16,64 --repetitions 5 --warmups 1 --horizons 1 --output artifacts/runs/phase-07/cts.json
npm run test:cache-browser
npm test -- tests/cts07.test.ts tests/cache07.test.ts tests/causal07.test.ts tests/integration07-cache-continuity.test.ts
```

O benchmark lança processos separados e conserva aquecimentos, repetições, comandos, hashes completos e resultados desfavoráveis. O modo com invalidação tem controlo convencional com a mesma alteração local. O teto de espera é explícito e o trabalho efetivamente concluído é registado. Comparar latência após confirmação com CPU total, preparação, dependências, I/O e memória; uma redução de latência não demonstra aceleração geral.

Os testes de continuidade usam mundos pequenos para tornar a comparação integral exata praticável. Não substituem os ensaios prolongados. O CTS permanece opt-in até existir evidência de benefício nos workloads representativos.

### Política medida de persistência

As matrizes capturadas usam `persistMinimumCostMs: 0` para exercer explicitamente as escritas e comparar os namespaces de disco, incluindo cálculos baratos. O padrão da API é 0,05 ms e pode dispensar essas escritas; o CTS continua desligado por omissão. Os números das matrizes pertencem à configuração medida, não certificam o custo da configuração padrão ou uma política otimizada de retenção. Mesmo o modo somente em memória tem custos de preparação, prova de entradas e resultados descartados. Priorizar operações caras e estáveis permanece trabalho futuro.
