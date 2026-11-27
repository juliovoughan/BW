# Fase 13 — execução canónica e cache de ações

Use o workload `phase13` para avaliar o percurso novo. A política opt-in preserva a comparação com a Fase 12 e a criação padrão do protótipo. [Modo padrão](artifacts/phases/phase-13/default-workload.md)

```sh
npm run check
npm run headless -- --workload phase13 --population 300 --minutes 4320 --stream
NODE_OPTIONS='--max-old-space-size=2048' node --import tsx tools/benchmark/phase13.ts --output /tmp/blackwater13-comparison.json
NODE_OPTIONS='--max-old-space-size=2048' node --import tsx tools/benchmark/phase13-cache-reset.ts --population 300 --minutes 4320 --mode reset --output /tmp/blackwater13-reset.json
NODE_OPTIONS='--max-old-space-size=2048' node --import tsx tools/benchmark/phase13-cache-reset.ts --population 300 --minutes 4320 --mode disabled --output /tmp/blackwater13-disabled.json
```

O benchmark de população usa 300 habitantes, três dias e cinco seeds, com `phase12` e profundidades 1, 3 e 5 para `phase13`. O ficheiro `.cases.jsonl` confirma cada cenário terminado. Para continuar, mantenha o mesmo caminho, runtime e configuração e acrescente `--resume true`. O percurso mede o save por streaming e guarda apenas as estatísticas. Os testes de checkpoint usam armazenamento separado. [Testes de fronteira](artifacts/phases/phase-13/cache-reset-tests.md)

Uma aplicação pode fornecer `ActionPlanCache` em `actionPlanCache` e ligar um `ComputationalCacheSystem` com identidade de mundo própria. O runtime consulta o cache quente durante decisões. A hidratação e escrita em disco são explícitas e podem ocorrer entre avanços. Em `phase13`, `actionPlanningLimit` configura o tamanho do plano derivado da sessão. [Estrutura e limites](artifacts/phases/phase-13/cache-schema.md)
