# Runner retomável e espaço para a Etapa 14.2

O braço `phase13` da 14.1 usou cerca de 531 MiB persistentes em cinco dias. A matriz aprovada inclui quatro braços urbanos, dois deles com sete dias, além das dez execuções pequenas. O overlay oferecia 2,1 GiB livres na abertura. Medimos os 277.572.301 B de páginas do checkpoint histórico e os 261.459.980 B de logs usando gzip nível 1 sem escrever na fonte. O tamanho comprimido foi 26.313.642 B para páginas e 24.555.307 B para logs. Essa amostra mede páginas independentes e blocos de log de até 2 MiB. O runner agrupa logs por hora, pelo que a ocupação final tem de ser medida nos próprios braços. Nenhum checkpoint ou log histórico foi alterado. [Medição e piloto](runner-pilot.json)

`--compact true` grava novas páginas de checkpoint e logs horários com gzip. O armazenamento continua a validar os hashes dos bytes originais. Cada membro gzip do log termina à hora, com fronteiras em bytes declaradas nos metadados. O leitor usa apenas a cadeia selecionada por `progress.json` e lê ambos os formatos. O runner confirma o SHA-256 e o tamanho do save portátil ao restaurar e mantém margem de 384 MiB. Para retomar a 14.1, usar a revisão dos drivers do respetivo manifesto, incluindo os ficheiros anteriores a esta extensão. [Runner](../../../../tools/audit/phase14-run.ts) · [Leitor](../../../../tools/audit/phase14-read.ts)

## Reprodução da neutralidade e retoma

O braço observado parou no fim do dia 1 e retomou em novo processo. O braço contínuo, sem observação e com armazenamento simples, confirmou o mesmo estado canónico e o mesmo commit de checkpoint. Foram recuperadas 49 amostras horárias contíguas, com observação regional, e eventos de compra, consumo e deslocação. A neutralidade medida aplica-se ao piloto de 20 habitantes. [Evidência](runner-pilot.json)

```sh
cd /workspace/blackwater-engine
export NODE_OPTIONS=--max-old-space-size=5120
bw142_pilot=/workspace/phase14-runs/14.2/runner-pilot
mkdir -p "$bw142_pilot"
node --import tsx tools/audit/phase14-run.ts --directory "$bw142_pilot/compact-observed" \
  --workload phase13 --population 20 --days 2 --seed phase06-endurance-v1 --sample-size 20 --compact true --max-blocks 1
node --import tsx tools/audit/phase14-run.ts --directory "$bw142_pilot/compact-observed" --resume
node --import tsx tools/audit/phase14-run.ts --directory "$bw142_pilot/plain-unobserved" \
  --workload phase13 --population 20 --days 2 --seed phase06-endurance-v1 --observe false
npm test -- tests/phase14-stage142-runner.test.ts
```

Para conferir cada braço, executar com `--resume` no mesmo código e `NODE_OPTIONS`. O runner abre o último checkpoint confirmado, hidrata e verifica o estado integral. Se o alvo já foi atingido, não avança a simulação. Usar `--inspect` para consultar estado e tentativas sem hidratar o mundo. Conservar os resultados compactados em volume persistente e parar antes de esgotar a margem. O runner não continua depois de o processo terminar.
