# Reprodução da Etapa 14.3

O controlo é a candidata final da 14.2 em `c9aae2639fbb61797444c1e4bbf59358d93d3158`. Cada braço novo regista os hashes da árvore de execução e da instrumentação. O avaliador confirma os manifestos históricos publicados antes de comparar os checkpoints partilhados. [Matriz de referência](../14.2-stabilization/matrix-status.json)

## Verificações dirigidas

```sh
npm run check
npm test -- tests/phase143-queue-retention.test.ts tests/phase143-retention-capacity.test.ts \
  tests/phase143-action-sequence.test.ts tests/phase143-shift-validation.test.ts
node --import tsx tools/audit/phase143-sequence-trace.ts --action trace
```

O restauro económico nas duas fronteiras de retenção usa `tools/audit/phase143-queue-retention.ts`. A prova de continuação da cadeia usa `phase143-sequence-trace.ts` com `--action prepare` e `--action replay` em dois processos, com o mesmo `--directory`. O caso de 300 habitantes usa `--population 300 --require-paid false`. O caso com tarifa usa `--population 30 --require-paid true`. Cada diretório de preparação deve ser vazio.

## Matriz retomável

Os comandos partem de `/workspace/blackwater-engine`. A candidata é um worktree separado e fixo com `node_modules` da instalação validada. O diretório persistente da 14.2 conserva os checkpoints e observações que compõem a referência.

```sh
export NODE_OPTIONS=--max-old-space-size=5120
bw143_root=/workspace/phase14-runs/14.3
bw142_archive=/workspace/phase14-runs/14.2/matrix-final
node --import tsx tools/audit/phase143-matrix-report.ts \
  --preflight true --baseline "$bw142_archive"
node --import tsx tools/audit/phase143-matrix.ts \
  --directory "$bw143_root/matrix" --candidate "$bw143_root/candidate-source" \
  --baseline "$bw142_archive" --scenario pilot
node --import tsx tools/audit/phase143-matrix.ts \
  --directory "$bw143_root/matrix" --candidate "$bw143_root/candidate-source" \
  --baseline "$bw142_archive" --scenario all
node --import tsx tools/audit/phase143-matrix-report.ts \
  --directory "$bw143_root/matrix" --output "$bw143_root/matrix-evaluation.json"
```

O comando da matriz retoma os braços interrompidos com manifesto compatível. O mesmo destino preserva os logs de tentativas. O controlador usa um lock comum e executa um braço por vez. Confirme que o controlador original terminou antes da retoma. Use um nome de saída novo para reavaliar uma matriz já inspecionada.

O piloto usa 20 habitantes durante dois dias. A equivalência oficial usa 300 durante seis dias em cinco seeds, com profundidade comportamental 1 e cinco configurações de cache. Um par adicional testa retoma em processo separado no dia 3 sob política 3. Os três braços urbanos usam 3.000 habitantes durante sete dias e profundidades comportamentais 1, 3 e 5. A observação utiliza checkpoints comprimidos e blocos de 24 horas.

## Auditoria dos prazos ARP

O leitor confirmado filtra `arp-failure` com os dois prazos registados e agrupa diferenças por motivo e sentido. Execute a partir da raiz para obter as contagens dos quatro braços arquivados.

```sh
node --import tsx --input-type=module - <<'JS'
import { confirmedPhase14Evidence } from './tools/audit/phase14-read.ts';
const root = '/workspace/phase14-runs';
const arms = [
  ['baseline-14.2', `${root}/14.2/matrix-final/urban-historical-phase06-endurance-v1-candidate`],
  ...['urban-b1', 'urban-b3', 'urban-b5'].map(arm => [arm, `${root}/14.3/matrix/${arm}`]),
];
for (const [arm, directory] of arms) {
  const { rows } = await confirmedPhase14Evidence(directory);
  const byReason = {};
  let withTwoClocks = 0;
  for await (const event of rows('events')) {
    if (event.channel !== 'arp-failure' || event.arpRetryAt === undefined || event.intentRetryAt === undefined) continue;
    withTwoClocks++;
    if (event.intentRetryAt === event.arpRetryAt) continue;
    const reason = byReason[event.reason ?? 'NOT_RECORDED'] ??= { intentEarlier: 0, intentLater: 0 };
    reason[event.intentRetryAt < event.arpRetryAt ? 'intentEarlier' : 'intentLater']++;
  }
  console.log(JSON.stringify({ arm, withTwoClocks, byReason }));
}
JS
```
