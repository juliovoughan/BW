# Fase 12 — fundação de intenções e ações

O workload `phase12` usa uma fila persistente por residente, com até oito intenções e uma ação ativa. O scheduler global continua a marcar os instantes de execução. A seleção usa primeiro o nível de prioridade e depois a utilidade. Uma ação diferida conserva a intenção enquanto aguarda o prazo ou nova evidência relevante. [Arquitetura](artifacts/phases/phase-12/architecture.md) · [Ciclo de vida](artifacts/phases/phase-12/intent-lifecycle.md)

O modo é opt-in. A configuração normal do protótipo e a do CTS experimental ficam como definidas nos respetivos workloads.

```sh
npm ci
npm run check
npm run headless -- --workload phase12 --population 100 --minutes 1440 --stream
npm run headless -- --load /tmp/fase11.save.json --workload phase12 --minutes 0 --save /tmp/fase12.save.json
```

A migração explícita traduz a rotina comprometida e a visita de abastecimento suspensa para a fila versionada. Os objetivos pessoais conservam o cursor e passam a propor novas intenções quando elegíveis. [Relatório de migração](artifacts/phases/phase-12/migration-report.md)

## Comparação e retoma

```sh
node --import tsx tools/benchmark/phase12.ts --populations 10,100,300,1000,3000 --minutes 1440 --output /tmp/blackwater12-pilots.json
node --import tsx tools/benchmark/phase12.ts --populations 300 --minutes 1440 --compare-planning true --planning-limit 3 --output /tmp/blackwater12-planning.json
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase07-endurance-supervisor.ts --worker-script phase12 --workload phase12 --directory artifacts/runs/phase-12/3000-30d --population 3000 --days 30 --seed phase06-endurance-v1 --block-minutes 2880 --max-blocks 1 --hard-timeout-ms 3600000
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase07-endurance-supervisor.ts --worker-script phase12 --directory artifacts/runs/phase-12/3000-30d --resume true --max-blocks 1 --hard-timeout-ms 3600000
```

Use o mesmo diretório, fingerprint do runtime e configuração ao retomar. O manifesto confirma o último checkpoint recuperável. O processo precisa de estar ativo para o ensaio avançar. [Resultados e estado de execução](artifacts/phases/phase-12/phase-summary.md) · [Caminhos fora da fila](artifacts/phases/phase-12/legacy-bypasses.md)

O ensaio registado em `/workspace/phase12-runs/3000-30d` concluiu os 30 dias e teve o save final verificado por restauro independente. O controlo de quatro dias usou o workload `phase11` na mesma revisão e conservou a seed e os parâmetros iniciais. [Série comparada](artifacts/phases/phase-12/matched-first-four-days.csv) · [Verificação do restauro](artifacts/phases/phase-12/resume-verification.json)

```sh
NODE_OPTIONS='--max-old-space-size=3840' node --import tsx tools/benchmark/phase12.ts --workload phase11 --populations 3000 --minutes 5760 --turn-minutes 60 --seed phase06-endurance-v1 --output /tmp/blackwater12-phase11-4d.json
```
