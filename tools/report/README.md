# Relatório consolidado por fase

`CHANGELOG_E_TESTES.txt` incorpora o changelog, metadados, resultados e todos os relatórios de texto arquivados, sem truncar os dados. Usa UTF-8/LF e apresenta datas em Europe/Lisbon preservando os timestamps UTC originais.

```sh
npx tsx tools/report/run.ts
```

O comando extrai as fases 01 e 02 diretamente dos commits de evidências `b1084d6` e `b122acb`, conservando os ficheiros originais em `artifacts/phases/phase-01` e `phase-02`. Não reexecuta testes antigos nem inventa os resultados nominais/durações individuais ausentes.

Para a fase 03, capturar os relatórios finais em `artifacts/phases/phase-03/` antes de registar a fase:

- `checks.log`: saída integral do check, incluindo typecheck, testes, validação e build.
- `vitest.json`: reporter JSON original do Vitest, com casos individuais.
- `commands.json`: `{ "recordedAt": "ISO timestamp", "commands": [{ "command": "...", "exitCode": 0, "startedAt": "...", "endedAt": "...", "durationMs": 123, "stdoutFile": "...", "stderrFile": "..." }] }`.
- Logs de stdout/stderr referidos no relatório de comandos; `environment.json` com versões e hardware visível.
- Benchmarks, ensaio prolongado e playtests como JSON/logs. Todos os `.json`, `.log`, `.txt` e `.csv` da pasta são incorporados integralmente.

```sh
npm run report:phase -- --phase 03 --source-commit SHA_COMPLETO --reports artifacts/phases/phase-03 --title "Evolução das personagens"
```

O script npm deve apontar para `tsx tools/report/run.ts`. Em alternativa, executar diretamente com `npx tsx`. `--recorded-at` aceita um timestamp ISO explícito caso `commands.json` não contenha `recordedAt` ou uma última data `endedAt`.

O commit de implementação deve existir antes do registo; o commit de evidências é feito depois. Assim o relatório não precisa de conter o hash do próprio commit que o adiciona. O changelog da nova fase deriva dos commits entre a implementação anterior e a atual.

Quando a fase anterior não contém o hash do próprio commit de evidências, a ferramenta encontra no Git o primeiro commit que registou o seu manifest. Isso evita atribuir novamente o arquivo da fase anterior ao changelog da seguinte, sem alterar os manifests históricos.

Cada `manifest.json` guarda SHA256/bytes dos ficheiros e totais de testes. Depois do registo, os relatórios são imutáveis: alteração, omissão, ficheiro extra ou mistura entre o total de `checks.log` e os casos de `vitest.json` produz erro. Só registar quando todas as capturas estiverem finalizadas. Os testes devem terminar antes de gerar o relatório; o próprio teste do gerador usa ficheiros temporários e não modifica os arquivos do projeto.

`--archives`, `--output` e `--repository` permitem caminhos alternativos explícitos. As fases devem ser consecutivas desde 01; não é permitido saltar ou trocar números/commits de fases existentes.
