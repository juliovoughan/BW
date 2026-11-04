# Causal Turn Scheduler experimental

O CTS é uma camada operacional opcional sobre o `WorldScheduler`. O modo normal
continua disponível com `createSimulation(...)` sem a opção `causal`.

## Trabalho operacional

Estão integrados no runtime real:

- preparação e reutilização da pontuação dos três cérebros humanos;
- seleção de parceiros sociais usada pelos cérebros individual e coletivo completo;
- calendários futuros usados pelo motor ambiental;
- até três fronteiras temporais distintas consultadas na fila existente;
- prioridades configuráveis, participantes preferenciais e cancelamento cooperativo;
- leitura e escrita opcionais nas duas caches BCCS.

A preparação não avança o relógio, não confirma comandos, não altera conhecimento
e não consome streams RNG canónicos. Só projeta necessidades para a conclusão de
atividades `idle`, `sleeping` ou `sheltering`. Refeições, viagens, salários,
conversas e outros efeitos físicos seguem integralmente o caminho convencional.
Uma projeção que deixou de corresponder aos argumentos reais é descartada.

Não estão preparados planos completos de `AutonomyEngine`, mercados futuros,
rotas alternativas ou a evolução meteorológica aleatória. O CTS permanece um
protótipo até os benchmarks demonstrarem benefício no workload pretendido.

## API headless

```ts
const simulation = createSimulation({
  seed: 'example', population: 300, workload: 'phase06',
  causal: {
    cache,                       // ComputationalCacheSystem opcional
    horizons: 1,
    maxOperations: 64,
    maxPreparationMs: 8,
    maxResidentBytes: 1024 * 1024,
    persistMinimumCostMs: 0.05,
    preparationPriority: ['environment', 'individual', 'batch', 'simple'],
  },
});

await simulation.prepareCausalTurns({ maxMs: 8, actorIds: ['citizen-id'] });
simulation.advance(30);           // cancela preparação ainda em curso
simulation.causal?.metrics();     // dados operacionais, fora do save
simulation.causal?.pausePreparation(true);
```

Não existe um loop de idle automático. O host determina quando disponibiliza
tempo e pode suspender a preparação em segundo plano. Os limites de operações e
tempo são verificados entre cálculos; uma operação síncrona não é interrompida a
meio. A cada 16 operações há uma oportunidade real para eventos do host. As
esperas opcionais de armazenamento têm deadline e cancelamento próprios, mesmo
quando um adaptador não responde.

As opções `causal` também são aceites por `Simulation.fromSave`,
`fromCheckpoint` e `fromJournal`. Constituem configuração da sessão e não
modificam o formato de persistência.

## Dependências e validade

As entradas possuem identidade da operação, instante lógico e dependências
compactas. Um locator determinístico localiza o resultado; o valor inclui a
prova exata dos argumentos consultados. Antes de reutilizar uma intenção ou
parceiro social, a prova completa é comparada. Uma colisão de locator causa um
miss, nunca autorização para reutilizar argumentos diferentes.

Os argumentos cognitivos não incluem o stock global de lojas. Esvaziar uma
padaria não modifica por si a memória de um cidadão distante. A execução da
compra continua a validar stock e pagamento no resolvedor real.
`validateCausalDependencies` distingue validade da intenção e possibilidade de
execução física: um conflito físico não reescreve crenças.

As caches devem receber identidade de linhagem e branch fornecida pelo host,
versão de schema/regras e hash da configuração. O nome do save ou a seed,
isoladamente, não identificam uma linhagem. O host deve preservar essa identidade
ao reabrir a mesma linhagem e criar outra ao criar uma branch independente.

## Limites e medições

O CTS tem orçamento residente próprio e integra o `MemoryBudgetManager` da
simulação. O BCCS mantém os seus próprios limites de RAM, escritas e disco. Os
valores declarados representam payloads/índices contabilizados; não são uma
garantia absoluta sobre o heap ou RSS do runtime JavaScript.

As métricas separam preparação, confirmação, cálculo, armazenamento,
fingerprints de dependências, validação, reutilização e invalidação. Estes
tempos sobrepõem-se e não devem ser somados como custos independentes.
`tools/benchmark/phase07-cts.ts` compara modos em processos separados e verifica
o hash portátil completo. Menor latência após a ação não implica menor CPU total.

Limpar qualquer cache apenas obriga a recalcular trabalho. O save e o journal
continuam a ser as fontes duráveis do estado confirmado.
