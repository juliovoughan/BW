# Reproduzir a validação 14.2

Os dois braços usam `phase13`, os mesmos dados, a mesma instrumentação e os parâmetros de `matrix.json`. O controlo é `4e41e24` e a candidata é `c9aae26`. A ferramenta de análise fica no checkout principal. O controlo da seed histórica tem uma paragem planeada no dia 5. A candidata da sessão original também foi retomada do dia 1 após o reinício observado do ambiente. Os hashes da matriz associam cada resultado ao checkpoint confirmado. [Configuração](matrix.json) · [Estado por braço](matrix-status.json) · [Retomas observadas](../PROGRESS.md)

## Matriz desde a origem

Usar Node 24.19.0 e o lockfile do projeto. A reprodução abaixo usa um destino vazio e executa os braços em série. Nos resultados arquivados, após a retoma de 30 de novembro as duas seeds urbanas usaram CPUs distintas em paralelo. Cada seed manteve apenas um braço ativo de cada vez. [Método](metrics-method.md)

```sh
cd /workspace/blackwater-engine
npm ci
export NODE_OPTIONS=--max-old-space-size=5120
bw142_src=$(git rev-parse --show-toplevel)
bw142_out=/workspace/phase14-runs/14.2-reproduction
mkdir -p "$bw142_out"
git worktree add --detach "$bw142_out/control" 4e41e247307bcb4fbff88925186d237998bc1c6c
git worktree add --detach "$bw142_out/candidate" c9aae2639fbb61797444c1e4bbf59358d93d3158
ln -s "$bw142_src/node_modules" "$bw142_out/control/node_modules"
ln -s "$bw142_src/node_modules" "$bw142_out/candidate/node_modules"
node --import tsx tools/audit/phase142-matrix.ts \
  --directory "$bw142_out/matrix" --control "$bw142_out/control" \
  --candidate "$bw142_out/candidate"
node --import tsx tools/audit/phase142-report.ts \
  --matrix artifacts/phases/phase-14/14.2-stabilization/matrix.json \
  --directory "$bw142_out/matrix" --output "$bw142_out/report.json" \
  --hourly-output "$bw142_out/hourly.jsonl"
```

Conservar o destino e os mesmos checkouts ao repetir a invocação do controlador após uma interrupção. A ferramenta retoma os braços com checkpoint selecionado e preserva os braços completos. Usar `--scenario small`, `--scenario urban-historical` ou `--scenario urban-second` para restringir o controlador. Repetir o relatório com um nome de saída novo.

## Leitura e avanço a partir de um checkpoint

O verificador é uma ferramenta de leitura. Copiá-lo para o checkout correspondente para que a simulação hidrate com o runtime exato do braço.

```sh
cp "$bw142_src/tools/audit/phase142-readback.ts" "$bw142_out/candidate/tools/audit/"
cd "$bw142_out/candidate"
node --import tsx tools/audit/phase142-readback.ts \
  --directory "$bw142_out/matrix/urban-historical-phase06-endurance-v1-candidate"
node --import tsx tools/audit/phase142-readback.ts \
  --directory "$bw142_out/matrix/urban-historical-phase06-endurance-v1-candidate" \
  --day 4 --through-day 5
```

As regressões dirigidas e as fontes do caso Wetland têm comandos próprios. [Relatório para revisão](review-for-claude.md) · [Diagnóstico Wetland](wetland/README.md) · [Piloto e formato](runner.md)
