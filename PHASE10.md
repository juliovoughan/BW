# Fase 10 — necessidades preditivas e despensa

O workload explícito `phase10` permite aos residentes comprar alimento antes de o precisarem, transportá-lo e guardá-lo na sua residência. As refeições usam alimento já adquirido. O resolvedor valida o dinheiro, o stock, a propriedade e o acesso físico em cada etapa. O horário comercial do cenário principal continua das 7h às 21h.

O cenário controlado confirmou a compra com fome moderada, o depósito e o consumo posterior com a loja fechada. O primeiro ensaio de escala revelou uma colisão de tarefas que podia substituir uma refeição no seu minuto de conclusão. A revisão `a1161e9` corrigiu a colisão e passou **638 testes em 95 ficheiros**, TypeScript, conteúdo e build. [Diagnóstico](artifacts/phases/phase-10/post-fix-meal-diagnosis.md) · [Retoma e reprodução](artifacts/phases/phase-10/continuation.md)

**3.000 habitantes por 30 dias** e **10.000 por um dia** concluíram com restauro dos checkpoints finais. A fome ≥90 passou de **8,89% para 4,60%** das observações horárias no A/B mensal com a Fase 09 corrigida. Às 7h do dia 30, passou de **627/2.979 para 25/3.000**. Todas as 177.155 refeições de rotina classificadas na Fase 10 usaram alimento próprio. As viagens pessoais aumentaram 65,6% e o save final cresceu 13,5%. Os 60 dias ficaram por executar. [Relatório e limites](artifacts/phases/phase-10/phase-summary.md) · [Gráfico de fome e consumo](artifacts/phases/phase-10/measurements/trajectory.svg)

- [Changelog curto em TXT](CHANGELOG_FASE_10.txt)
- [Pacote de evidências em ZIP](artifacts/phase-10-evidence.zip)
- [Modelo, comandos e limites](docs/PREDICTIVE_FOOD10.md)
- [Desenho técnico](artifacts/phases/phase-10/design.md)
- [Verificação do estado inicial comparável](artifacts/phases/phase-10/matched-initial-state.json)
- [Testes de integração](artifacts/phases/phase-10/integration-test-verified.json)

```sh
npm run headless -- --workload phase10 --population 100 --minutes 4320 --seed phase06-endurance-v1
npm run headless -- --load fase09.json --workload phase10 --minutes 1440
```
