# Execução e retoma da Fase 11

A fonte operacional corrigida é `9b1f3f4cb64642f09b3f9d1bfd2d6bf699a5abf4`. O primeiro ensaio integrou o runtime de `92add6b`, foi interrompido explicitamente após seis dias confirmados e permanece no diretório `phase11-main-3000-30d`. A repetição começa no dia zero em um diretório próprio, com a mesma seed. Os checkpoints exigem a assinatura exata do runtime e da instrumentação. Tratar cada revisão que altere a simulação como uma trajetória distinta. A referência de comparação é a execução de 30 dias da Fase 10, com seed `phase06-endurance-v1`. [Baseline](baseline.json) · [Estado inicial](matched-initial-state.json)

O ensaio principal de 30 dias usa `/workspace/blackwater11-runs/phase11-guarded-3000-30d`. O campo `boundary` de `progress.json` indica o último checkpoint confirmado. O worker inicial tem limite de sete blocos. O controlador seguinte confirma blocos de até dez dias e conserva os registos de cada tentativa. Os processos precisam do ambiente ativo. Depois do fim ou reinício do ambiente, verificar o manifesto e o proprietário vivo antes de retomar.

```sh
export NODE_OPTIONS='--max-old-space-size=5120'
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase11 --directory /workspace/blackwater11-runs/phase11-guarded-3000-30d \
  --resume true --max-blocks 7 --hard-timeout-ms 7200000
python3 -B tools/benchmark/phase09-complete.py \
  --directory /workspace/blackwater11-runs/phase11-guarded-3000-30d \
  --output /workspace/blackwater11-runs/phase11-main-resume-report.json
```

Para um ensaio novo, substituir `--resume true` por `--workload phase11 --population 3000 --days 30 --seed phase06-endurance-v1` e escolher um diretório vazio. Comparar as medições com o mesmo horizonte, tamanho da população e seed. O ensaio usa CTS desligado e checkpoints segmentados em Node.

Quando o dia 30 estiver confirmado, a extensão separada para 60 dias parte do checkpoint final, verifica a fonte e conserva os registos do pai. A extensão só mexe no horizonte de término. O stress de 10.000 habitantes dura um dia. Executar um único mundo grande por vez.

```sh
python3 -B tools/benchmark/extend-endurance.py \
  --directory /workspace/blackwater11-runs/phase11-guarded-3000-30d \
  --output-directory /workspace/blackwater11-runs/phase11-guarded-3000-60d --days 60
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --worker-script phase11 --directory /workspace/blackwater11-runs/phase11-guarded-3000-60d \
  --resume true --max-blocks 3 --hard-timeout-ms 7200000
python3 -B tools/benchmark/phase09-complete.py \
  --directory /workspace/blackwater11-runs/phase11-guarded-3000-60d \
  --output /workspace/blackwater11-runs/phase11-extended-resume-report.json
python3 -B tools/report/phase11.py \
  --directory /workspace/blackwater10-runs/final-phase10-3000-30d \
  --directory /workspace/blackwater11-runs/phase11-guarded-3000-30d \
  --output-directory artifacts/runs/phase11-report
```

A atribuição por objetivo da viagem usa apenas as notificações de pernas aceites. O relatório confronta essa contagem com o ledger canónico. A Fase 10 histórica só dispõe dos totais canónicos para a série mensal. O par de 100 habitantes usa o mesmo observador dos dois lados e pode medir deslocações exclusivas de abastecimento.

Os seis dias da primeira tentativa e a intervenção controlada do dia 1 ao dia 3 têm conjuntos próprios de evidência. [Paragem confirmada](pre-guard-stop.json) · [Comparação](price-guard-comparison.json) · [Extensão verificada](fork-validation.json)

O ensaio corrigido de 1.000 habitantes retomou do checkpoint inicial depois de o PID que tinha o lock deixar de existir. A tentativa anterior ficou `INCOMPLETE` sem evidência de sinal ou OOM. A retoma confirmou os três dias. A fila de ensaios é registada em `/workspace/blackwater11-runs/continue-guarded.out`. [Retoma de 1.000 habitantes](guarded-1000-resume.stdout.log) · [Assinatura final](guarded-source.json)

## Fronteiras finais validadas

Os três ensaios maiores terminaram. Cada restauro isolado verificou o hash portátil completo, o número de bytes, a integridade e a conservação no checkpoint final. A série de 60 dias herda as fronteiras 0–30 do ensaio mensal. Os diretórios abaixo conservam os checkpoints no workspace, com os comandos anteriores para reproduzir ou estender outra execução.

| Diretório sob `/workspace/blackwater11-runs` | Último dia | Minuto lógico | Estado |
| --- | ---: | ---: | --- |
| `phase11-guarded-3000-30d` | 30 | 43.620 | `PASSED` |
| `phase11-guarded-3000-60d` | 60 | 86.820 | `PASSED` |
| `phase11-guarded-10000-1d` | 1 | 1.860 | `PASSED` |

A evidência portátil inclui manifestos, perfis, resultados por bloco e logs, sem o payload volumoso dos checkpoints. Os logs da tentativa interrompida continuam no arquivo como evidência parcial com seis dias confirmados. [Arquivo bruto](raw-endurance.zip) · [Restauro de 30 dias](guarded-main-readback.json) · [Restauro de 60 dias](guarded-60-readback.json) · [Restauro do stress](guarded-stress-readback.json)
