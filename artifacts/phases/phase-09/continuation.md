# Reproduzir a validação da Fase 09

O ensaio principal terminou com 30 dias confirmados em 16 de novembro de 2026. A leitura do checkpoint final em 17 de novembro reproduziu o SHA-256 `537c7799e498445a8f90686bc95d202a985ca06ac29cac9108c30aecc245333f` e 234.013.691 bytes. A conservação foi verificada contra os totais iniciais. O replay 7→8 verificou a continuação. [Leitura integral](final-readback-30.json) · [Replay](final-replay-07-08.json)

Os três ensaios finais usaram a fonte operacional `49f494c7653925e73d76541c1f987fc732b5c115` e a assinatura `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd`. Os controladores encerraram. Os estados e checkpoints permanecem nos diretórios de origem em `/workspace/blackwater09-runs/main-{1000-final-1d,3000-final-30d,10000-final-1d}`. O arquivo de telemetria inclui os manifestos, as medições e os logs usados para verificar a trajetória. [Índice de proveniência](raw-final/index.json)

Para repetir com um mundo novo, executar na raiz do projeto com Node 24, após `npm ci`. Escolher diretórios de saída novos. O primeiro comando conclui um bloco diário. O segundo retoma o mesmo mundo em invocações limitadas até ao alvo.

```sh
export NODE_OPTIONS='--max-old-space-size=5120'
node --import tsx tools/benchmark/phase09-run.ts --directory artifacts/runs/phase09-new --population 3000 --days 30 --seed phase06-endurance-v1 --max-blocks 1
python3 -B tools/benchmark/phase09-complete.py --directory artifacts/runs/phase09-new --output artifacts/runs/phase09-new-controller.json
```

Para verificar a leitura de um checkpoint, usar um diretório de ensaio existente, a fonte correspondente e um ficheiro de relatório novo. A opção `--minutes 0` verifica o próprio ponto de recuperação. A opção `--minutes 1440` avança até ao checkpoint do dia seguinte para comparação.

```sh
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase08-replay.ts --directory /workspace/blackwater09-runs/main-3000-final-30d --prefix-day 30 --minutes 0 --output artifacts/runs/check-final-day30.json
```

A fonte v1 `da2b19c` conserva a tentativa interrompida aos 4 dias e 5 horas. A fonte intermédia `8d6742e` conserva os seus resultados de um dia. A tabela final usa apenas a trajetória da fonte `49f494c`. [Resultados finais](final-outcomes.md) · [Execução dos testes complementares](checks/post-final-queue.json)
