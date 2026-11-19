# Fase 10 — necessidades preditivas e despensa

O workload explícito `phase10` permite aos residentes comprar alimento antes de o precisarem, transportá-lo e guardá-lo na sua residência. As refeições usam alimento já adquirido. O resolvedor valida o dinheiro, o stock, a propriedade e o acesso físico em cada etapa. O horário comercial do cenário principal continua das 7h às 21h.

O cenário controlado confirmou a compra com fome moderada, o depósito e o consumo posterior com a loja fechada. O ensaio de escala revelou uma colisão de tarefas que podia substituir uma refeição ao chegar o seu minuto de conclusão. A revisão `a1161e9` corrige a colisão. A revisão passou 638 testes em 95 ficheiros, TypeScript, conteúdo e build. A nova execução de 3.000 habitantes parte do mesmo estado inicial do primeiro ensaio. Os ensaios corrigidos até 1.000 habitantes estão confirmados. [Reprodução](artifacts/phases/phase-10/recovery-boundary-before.log) · [Teste corrigido](artifacts/phases/phase-10/recovery-boundary-after.log) · [Retoma](artifacts/phases/phase-10/continuation.md)

- [Changelog curto em TXT](CHANGELOG_FASE_10.txt)
- [Modelo, comandos e limites](docs/PREDICTIVE_FOOD10.md)
- [Desenho técnico](artifacts/phases/phase-10/design.md)
- [Verificação do estado inicial comparável](artifacts/phases/phase-10/matched-initial-state.json)
- [Testes de integração](artifacts/phases/phase-10/integration-test-verified.json)

```sh
npm run headless -- --workload phase10 --population 100 --minutes 4320 --seed phase06-endurance-v1
npm run headless -- --load fase09.json --workload phase10 --minutes 1440
```
