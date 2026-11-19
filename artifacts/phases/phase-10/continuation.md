# Retoma dos ensaios da Fase 10

A fonte operacional é `a1161e94b267242a3d9c437f4d8148edbb1cbec8`, com a assinatura de runtime `062c94cc835bb4a49b3025abc2bd3efa44977db0bb5a096bdfe624b8240aded7`. Preservar essa fonte e as opções da execução durante a validação.

O ensaio corrigido em `/workspace/blackwater10-runs/final-phase10-3000-30d` completou 30 dias. O `progress.json` aponta para o último checkpoint confirmado. A primeira invocação confirmou sete blocos diários. O controlador retomou dos dias 7, 17 e 27, confirmou o dia 30 e libertou o lock. Foram depois verificados o restauro integral, o stress de 10.000 cidadãos por um dia e a agregação. O controlador e os processos precisam do ambiente ativo. Os checkpoints permitem retoma explícita. [Execuções e tentativas](measurements/endurance.json) · [Leitura integral](final-readback.json)

Se um processo parar, verificar primeiro o estado, os logs do supervisor e se existe um proprietário vivo da execução. Caso tenha parado antes de confirmar o alvo, retomar com a mesma fonte e o heap original. O worker valida a fase, a configuração, o proprietário do lock e o checkpoint antes de avançar.

```sh
export NODE_OPTIONS='--max-old-space-size=5120'
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase10 \
  --directory /workspace/blackwater10-runs/final-phase10-3000-30d \
  --resume true --max-blocks 7 --hard-timeout-ms 7200000
python3 -B tools/benchmark/phase09-complete.py \
  --directory /workspace/blackwater10-runs/final-phase10-3000-30d \
  --output /workspace/blackwater10-runs/phase10-3000-new-controller.json
```

A leitura de um checkpoint sem avançar horas pode usar o replay existente. Dar sempre um nome novo ao relatório quando se repete uma validação.

```sh
node --import tsx tools/audit/phase08-replay.ts \
  --directory /workspace/blackwater10-runs/final-phase10-3000-30d \
  --prefix-day 30 --minutes 0 --output artifacts/runs/phase10-checkpoint30.json
```

A tentativa anterior, fonte `97c073e`, ficou confirmada até 6 dias e 11 horas. O supervisor recebeu SIGTERM explícito depois de reproduzido o defeito de reinício de refeições. A tentativa e as medições anteriores à correção foram preservadas em `stable-phase10-3000-30d` e `pre-fix-comparison/`. A execução corrigida parte do dia zero no seu próprio diretório. [Registo do sinal](pre-fix-stop.json) · [Regressão anterior](recovery-boundary-before.log) · [Verificação corrigida](recovery-boundary-after.log)

O controlo longo usa os 30 dias históricos corrigidos em `/workspace/blackwater09-runs/food09-corrected-3000-30d`. Verificou-se a igualdade completa dos checkpoints iniciais, exceto o campo de workload. Os dois ensaios usam a seed `phase06-endurance-v1`, horários de 7h a 21h e amostra de dez atores. Os outputs do controlo longo preservam a instrumentação e época originais. A comparação curta de 100 habitantes dura três dias e foi executada com o mesmo driver e fonte para os dois modos.

```sh
python3 -B tools/report/phase10.py \
  --directory /workspace/blackwater09-runs/food09-corrected-3000-30d \
  --directory /workspace/blackwater10-runs/final-phase10-3000-30d \
  --directory /workspace/blackwater10-runs/final-phase09-100 \
  --directory /workspace/blackwater10-runs/final-phase10-100 \
  --output-directory artifacts/runs/phase10-report
python3 -B tools/report/phase10-plots.py \
  --directory artifacts/runs/phase10-report \
  --output artifacts/runs/phase10-report/trajectory.svg
```

A leitura e o stress só devem iniciar depois de o mundo principal libertar o lock. Uma prova parcial inclui exclusivamente a cadeia confirmada. Os registos brutos permitem regenerar as medições sem carregar os checkpoints. [Prova comparável](matched-initial-state.json) · [Configuração e opções](../../../docs/PREDICTIVE_FOOD10.md) · [ZIP de registos](raw-endurance.zip)
