# 14.1 — Runner e retoma

O driver usa o runner transacional da Fase 07 com suporte headless a `phase13`. Cada avanço observa uma hora lógica. O controlador mantém a identidade do runtime, das ferramentas, a configuração, os slots e os hashes portáteis. Uma tentativa posterior pode reabrir apenas o progresso confirmado com o mesmo driver. Os sidecars de observação são publicados antes de o manifesto selecionar o checkpoint. O leitor verifica a cadeia e os comprimentos confirmados por tentativa. Dados além da última fronteira são preservados nas saídas parciais. [Runner](../../../../tools/audit/phase14-run.ts) · [Leitor](../../../../tools/audit/phase14-read.ts)

## Piloto e replay

O piloto usa o mesmo runner com população reduzida. A comparação de neutralidade usa o mesmo seed, duração e workload com e sem observação. A cena controlada usa operações válidas no resolvedor para obter uma compra, uma perna física, uma suspensão e uma retoma observada. Comparar os hashes canónicos, incluindo RNG e scheduler. [Desenho](replay-design.md)

Depois da validação do piloto, os braços oficiais usam destinos persistentes separados. Correr os braços sequencialmente para reduzir contenção. Fixar, antes do primeiro processo, seed, tamanho, duração, horários do cenário e cota de memória.

```sh
cd /workspace/blackwater-engine
export NODE_OPTIONS='--max-old-space-size=5120'
bw14_root=/workspace/phase14-runs/14.1
mkdir -p "$bw14_root"
for bw14_workload in phase12 phase13; do
  test ! -e "$bw14_root/$bw14_workload"
  node --import tsx tools/audit/phase14-run.ts \
    --directory "$bw14_root/$bw14_workload" --workload "$bw14_workload" \
    --population 3000 --days 5 --seed phase06-endurance-v1 --sample-size 40 \
    > "$bw14_root/$bw14_workload.log" 2>&1
done
```

Para retomar um braço confirmado, conservar o mesmo `NODE_OPTIONS` e usar:

```sh
node --import tsx tools/audit/phase14-run.ts \
  --directory /workspace/phase14-runs/14.1/phase12 --resume
```

Usar o diretório `phase13` para a candidata. Acrescentar `--max-blocks 1` para uma fronteira por processo. `--inspect` consulta estado e tentativas sem carregar a simulação. Validar `progress.json` para confirmar que a fronteira final é 7.620 e o estado é `PASSED`. Um término do ambiente exige retoma explícita.

### Reprodução do piloto neutro

```sh
cd /workspace/blackwater-engine
export NODE_OPTIONS='--max-old-space-size=5120'
bw14_pilot=/workspace/phase14-runs/14.1/pilot
mkdir -p "$bw14_pilot"
for bw14_workload in phase12 phase13; do
  bw14_traced="$bw14_pilot/$bw14_workload-observed"
  bw14_quiet="$bw14_pilot/$bw14_workload-unobserved"
  node --import tsx tools/audit/phase14-run.ts --directory "$bw14_traced" \
    --workload "$bw14_workload" --population 100 --days 2 --seed phase06-endurance-v1 --max-blocks 1
  node --import tsx tools/audit/phase14-run.ts --directory "$bw14_traced" --resume
  node --import tsx tools/audit/phase14-run.ts --directory "$bw14_quiet" \
    --workload "$bw14_workload" --population 100 --days 2 --seed phase06-endurance-v1 --observe false
done
```

Comparar `boundary.portableSha256` e `boundary.portableBytes` dos dois `progress.json` dentro de cada workload. O piloto dirigido tem comando e saída próprios. [Comando dirigido](pilot-controlled.command.json) · [Saída](pilot-controlled.json)
