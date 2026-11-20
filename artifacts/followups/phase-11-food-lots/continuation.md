# Reprodução e recuperação do complemento

O ensaio de referência parte do dia zero com a versão `5c2f1ac`, assinatura de runtime em `runtime-source.json` e seed `phase06-endurance-v1`. A máquina do ensaio tem Node v24.19.0, dois CPUs de quota e limite de 8 GiB. O processo usa heap até 5.120 MiB. O historial inicial conserva as alterações só quando o runner confirma a fronteira e escreve o manifesto.

O diretório mensal em curso é `/workspace/blackwater11-lots-runs/candidate-3000-30d`. Consultar `progress.json` e verificar a existência de um proprietário vivo antes de emitir um novo comando. Se a máquina se desligar, a continuidade requer execução explícita com o mesmo diretório e runtime. Um teste iniciado e ainda sem meta confirmada permanece incompleto.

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
