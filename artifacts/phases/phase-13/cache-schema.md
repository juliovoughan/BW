# Cache descartável de planos

`ActionPlanCache` guarda listas de pedidos produzidos por um cálculo puro. A chave dos planos de trabalho usa a versão `work-shifts-v1`, ator, local de trabalho, começo do bloco de turnos, duração do turno e profundidade. O contrato de trabalho e a passagem do relógio permitem reconstruir a mesma lista. A consulta síncrona compara a chave exata. Uma divergência local remove apenas a entrada daquele ator. [Planeador](../../../packages/simulation/src/actions/derived-plan.ts) · [Cache](../../../packages/simulation/src/actions/derived-cache.ts)

Cada entrada em memória contém uma chave e uma lista separada e congelada de até oito pedidos. O limite predefinido é 1 MiB de bytes JSON codificados para as chaves e os pedidos, além de 4.096 entradas. São limites configuráveis e qualquer um deles pode ser zero. Quando um limite é alcançado, a próxima admissão remove as entradas usadas há mais tempo. O tamanho em memória JavaScript também depende das estruturas internas do processo. `metrics()` regista ocupação, máximo observado, consultas, falhas de consulta, invalidações, expulsões e limpezas. [Implementação](../../../packages/simulation/src/actions/derived-cache.ts)

## Persistência opcional

O consumidor pode injetar uma instância de `ComputationalCacheSystem` com linhagem e configuração próprias. `persist`, `hydrate`, `flush` e `reset` operam fora do avanço síncrono da simulação. O BCCS usa os adaptadores existentes para Node e IndexedDB, segmentos limitados e verificados por SHA-256, e os orçamentos próprios do namespace `turn`. [BCCS](../../../packages/core/src/computational-cache/README.md)

| Campo persistido do cache | Significado |
| --- | --- |
| `version` | Versão `1` do envelope do plano descartável |
| `key` | Prova exata dos inputs usados pelo planeador |
| `requestsJson` | Pedidos codificados com a ordem original dos campos |
| Epoch e identidade BCCS | Época lógica fornecida pelo consumidor, versão das regras e linhagem do mundo |

A hidratação valida versão, chave, estrutura e limites. Um segmento corrompido, uma chave divergente ou uma limpeza concorrente devolve uma falha de consulta. `clearCache()` limpa a RAM local. `reset()` limpa a RAM de imediato e pede a eliminação da geração do namespace `turn` para aquela identidade. Uma identidade dedicada permite preservar outras operações de cache do mesmo mundo. A lista pode voltar a ser calculada quando um NPC precisar dela. [Testes de persistência, corrupção e corrida com limpeza](../../../tests/action13-cache.test.ts)

No microteste com o adaptador Node, os planos do instante inicial das cinco seeds ocuparam entre 269.579 e 285.945 bytes em ficheiros do Turn Cache, para 179 a 191 planos por seed. Todos os planos foram lidos após reabrir o cache. A eliminação baixou a ocupação a zero e o save conservou o seu hash. Os ensaios de três dias usaram cache em RAM. [Medição de armazenamento](persistent-cache-volume.json)

```sh
npm test -- tests/action13-cache.test.ts
```
