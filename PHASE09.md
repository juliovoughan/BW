# Fase 09 — Adaptive Recovery Planner

Esta fase integra recuperação causal após falhas importantes, mantendo Utility AI, scheduler, resolvedor e economia existentes. Os hooks automáticos incluem refeições falhadas, viagens recusadas e salários efetivamente em atraso. O ARP é elegível apenas para ações dos níveis **4 — importantes** e **5 — vitais**. Conversas dos níveis 2 e 3 e ações fúteis do nível 1 não o ativam.

- [Contrato, ativação, rotas e limites](docs/recovery.md).
- [Decisões de desenho](artifacts/phases/phase-09/design.md).
- [Catálogo estruturado de falhas](artifacts/phases/phase-09/failure-catalog.json).
- [Baseline executado](artifacts/phases/phase-09/baseline.json).
- [Resumo de implementação e validação](artifacts/phases/phase-09/phase-summary.md).
- [Bugs e limitações](artifacts/phases/phase-09/bugs.md).
- [Recomendações seguintes](artifacts/phases/phase-09/recommendations-phase10.md).

A revisão corrigida v2 foi congelada em **`8d6742e`**, com **605/605 testes em 87 ficheiros**, typecheck, validação de conteúdo e build aprovados. O ensaio v2 de 1.000 habitantes por um dia passou; o novo principal de 3.000 tem alvo de 30 dias e ainda não está certificado como concluído. Ver [validação](artifacts/phases/phase-09/validation-v2.json) e [fonte/âncora](artifacts/phases/phase-09/v2-source-and-anchor.json).

A revisão inicial v1 foi guardada em `da2b19c`. O seu ensaio principal confirmou **4 dias completos e mais 5 horas**, antes de uma interrupção intencional por `SIGINT` para corrigir o backoff após sucesso, a perceção de falhas e os metadados que afetavam a telemetria. O estado registado é `EXTERNALLY_INTERRUPTED`, não uma falha de integridade. O checkpoint e as tentativas anteriores foram preservados; os resultados v1/v2 permanecem separados.

Para executar um mundo novo com o componente, usar `Simulation.create({ workload: 'phase09', recovery: true, ... })`. O controlo A/B usa `recovery: false`. Um save `phase06` recebe a recuperação mediante upgrade explícito `Simulation.fromSave(save, { recovery: true })`; saves anteriores aos sistemas urbanos exigem também `workload: 'phase09'`. Carregá-los normalmente não ativa o ARP.

```sh
node --import tsx tools/benchmark/phase09-scenarios.ts --output artifacts/runs/phase-09/scenarios.json
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase09-run.ts --directory artifacts/runs/phase-09/example --population 3000 --days 30 --seed phase06-endurance-v1 --max-blocks 1
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase09-run.ts --directory artifacts/runs/phase-09/example --resume true --max-blocks 1
```

Os comandos de resistência exigem revisão e configuração estáveis. Não continuam automaticamente após o encerramento do ambiente. Um ensaio v1 não deve ser retomado com regras v2: a retoma da referência exige o checkout v1, e o novo ensaio corrigido usa outro diretório. O [resumo](artifacts/phases/phase-09/phase-summary.md) identifica quantos dias foram efetivamente confirmados e distingue ensaios concluídos, parciais e não executados. Os 60 dias da Fase 08 permanecem uma evidência histórica separada.
