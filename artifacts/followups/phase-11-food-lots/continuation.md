# Reprodução e recuperação do complemento

O ensaio de referência parte do dia zero com a versão `5c2f1ac`, assinatura de runtime em `runtime-source.json` e seed `phase06-endurance-v1`. A máquina do ensaio tem Node v24.19.0, dois CPUs de quota e limite de 8 GiB. O processo usa heap até 5.120 MiB. O historial inicial conserva as alterações só quando o runner confirma a fronteira e escreve o manifesto.

Os checkpoints, o manifesto e os logs do ensaio mensal estão em `/workspace/blackwater11-lots-runs/candidate-3000-30d`. Os comandos abaixo recuperam uma execução que tenha parado antes da meta. Consultar `progress.json` e verificar que o processo anterior terminou antes de retomar. A retoma requer o diretório de execução e o mesmo runtime.

```sh
export NODE_OPTIONS='--max-old-space-size=5120'
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase11 --directory /workspace/blackwater11-lots-runs/candidate-3000-30d \
  --resume true --max-blocks 7 --hard-timeout-ms 7200000
python3 -B tools/benchmark/phase09-complete.py \
  --directory /workspace/blackwater11-lots-runs/candidate-3000-30d \
  --output /workspace/blackwater11-lots-runs/candidate-30d-explicit-resume.json
```

Para reproduzir a partir do zero, usar um diretório novo e `--workload phase11 --population 3000 --days 30 --seed phase06-endurance-v1 --sample-size 10`. Guardar o comando e o hash observado. As tentativas e fronteiras anteriores já seladas continuam no arquivo da Fase 11. [Script da execução](commands-endurance.sh) · [Resultados anteriores](../../phases/phase-11/phase-summary.md)

O ensaio terminou com `PASSED` aos 30 dias e o checkpoint final foi relido integralmente. O arquivo bruto conserva os metadados, logs de tentativas e séries usadas para gerar os relatórios. Os checkpoints recuperáveis permanecem no diretório de execução. [Restauro](final-3000-readback.json) · [Arquivo bruto](raw-endurance.zip) · [Geração dos relatórios](commands-postprocess.sh)

A extensão de 60 dias ficou `NOT_RUN`. Havia 2.643.103.744 bytes livres e a metade adicional do ensaio anterior já tinha consumido 2.919.788.544 bytes, excluindo os hardlinks dos primeiros 30 dias. A mesma política de checkpoints teria ainda de deixar margem para escritas em curso. Para estender a execução a partir do checkpoint confirmado numa unidade com capacidade suficiente, preparar um diretório novo e retomar nele. [Decisão de capacidade](extension-decision.json)

```sh
python3 -B tools/benchmark/extend-endurance.py \
  --directory /workspace/blackwater11-lots-runs/candidate-3000-30d \
  --output-directory /workspace/blackwater11-lots-runs/candidate-3000-60d --days 60
export NODE_OPTIONS='--max-old-space-size=5120'
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase11 --directory /workspace/blackwater11-lots-runs/candidate-3000-60d \
  --resume true --max-blocks 3 --hard-timeout-ms 7200000
python3 -B tools/benchmark/phase09-complete.py \
  --directory /workspace/blackwater11-lots-runs/candidate-3000-60d \
  --output /workspace/blackwater11-lots-runs/candidate-60d-completion.json
```

O stress de 10.000 habitantes por um dia continua documentado para a revisão anterior. O formato físico de lotes v1 permaneceu em uso e o complemento passou nas comparações curtas até 3.000 habitantes. [Stress histórico](../../phases/phase-11/measurements/endurance.json)
