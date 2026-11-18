# Fase 09 — Adaptive Recovery Planner

**Complemento sobre alimentação.** A correção do ARP foi confirmada em replays controlados e numa nova simulação de 30 dias. O relatório consolidado inclui a entrega original, o diagnóstico, o teste do horário das lojas e a validação de 616 testes. [TXT consolidado](CHANGELOG_FASE_09_COMPLETO.txt) · [ZIP com a entrega e os testes](artifacts/phase-09-com-food.zip) · [Diagnóstico](artifacts/followups/food09/diagnosis.md)

Esta fase integra recuperação causal após falhas importantes, mantendo Utility AI, scheduler, resolvedor e economia existentes. Os hooks automáticos incluem refeições falhadas, viagens recusadas e salários efetivamente em atraso. O ARP é elegível apenas para ações dos níveis **4 — importantes** e **5 — vitais**. Conversas dos níveis 2 e 3 e ações fúteis do nível 1 não o ativam.

- [Contrato, ativação, rotas e limites](docs/recovery.md).
- [Decisões de desenho](artifacts/phases/phase-09/design.md).
- [Catálogo estruturado de falhas](artifacts/phases/phase-09/failure-catalog.json).
- [Baseline executado](artifacts/phases/phase-09/baseline.json).
- [Resumo de implementação e validação](artifacts/phases/phase-09/phase-summary.md).
- [Bugs e limitações](artifacts/phases/phase-09/bugs.md).
- [Recomendações seguintes](artifacts/phases/phase-09/recommendations-phase10.md).

A revisão operacional `49f494c` concluiu os **30 dias com 3.000 habitantes iniciais** e o stress de **10.000 por um dia**. O replay do dia 7 ao dia 8 e a leitura integral do checkpoint do dia 30 reproduziram os hashes esperados. A suíte de fecho passou **615/615 testes em 89 ficheiros**, incluindo os cinco testes do controlador acrescentados aos 610 da revisão operacional. TypeScript, conteúdo e build passaram. [Suíte de fecho](artifacts/phases/phase-09/checks/vitest-close.json) · [Ensaio principal](artifacts/phases/phase-09/run-data-final/endurance.json) · [Leitura final](artifacts/phases/phase-09/final-readback-30.json).

Em dois cidadãos sem dinheiro do save histórico, o ARP reduziu de 47 para uma as tentativas falhadas de refeição por pessoa nas 24 horas seguintes. Ambos terminaram com fome 100. Na cidade simulada por 30 dias, às 07:00 finais, **2.041 de 2.999 residentes** tinham fome ≥90. O mesmo marco da Fase 08 tinha 530 de 3.000. Investigar esta diferença e os meios reais de acesso a alimento tem prioridade sobre expandir o ARP. [Comparação histórica](artifacts/phases/phase-09/historical-comparison.md) · [Comparação das duas trajetórias](artifacts/phases/phase-09/paired-30d-observations.md).

A revisão inicial v1 foi guardada em `da2b19c`. O seu ensaio principal confirmou **4 dias completos e mais 5 horas**, antes de uma interrupção intencional por `SIGINT` para corrigir o backoff após sucesso, a perceção de falhas e os metadados que afetavam a telemetria. O estado registado é `EXTERNALLY_INTERRUPTED`. A revisão intermédia `8d6742e` passou 605 testes; depois foi detetada e corrigida uma divergência ao restaurar tarefas já devidas num save interrompido. Cada fonte e tentativa permanece separada, com checkpoint preservado.

O [changelog TXT da fase](CHANGELOG_FASE_09.txt) reúne alterações e provas sem incorporar saves ou logs gigantes. Planeamento geral de longo prazo e integração de todos os futuros serviços vitais continuam parciais. Não foi integrada uma otimização geral de CPU/RAM.

Para executar um mundo novo com o componente, usar `Simulation.create({ workload: 'phase09', recovery: true, ... })`. O controlo A/B usa `recovery: false`. Um save `phase06` recebe a recuperação mediante upgrade explícito `Simulation.fromSave(save, { recovery: true })`; saves anteriores aos sistemas urbanos exigem também `workload: 'phase09'`. Carregá-los normalmente não ativa o ARP.

```sh
node --import tsx tools/benchmark/phase09-scenarios.ts --output artifacts/runs/phase-09/scenarios.json
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase09-run.ts --directory artifacts/runs/phase-09/example --population 3000 --days 30 --seed phase06-endurance-v1 --max-blocks 1
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase09-run.ts --directory artifacts/runs/phase-09/example --resume true --max-blocks 1
```

Para repetir a medição, usar um diretório novo e manter a versão da engine e a configuração durante as retomas. Cada execução guarda o progresso e verifica o último checkpoint confirmado. O ensaio opcional de 60 dias da Fase 09 ficou por executar. [Dados e limites](artifacts/phases/phase-09/phase-summary.md).
