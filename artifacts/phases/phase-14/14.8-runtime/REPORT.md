# Blackwater 14.8 · Compatibilidade de runtime

**BW14-RUNTIME-001 · Parcial.** Os percursos verificados no protótipo, na CLI e na API passaram após duas correções de compatibilidade. O replay arquivado de `phase05` executou com integridade, mas divergiu do hash histórico. **BW14-RUNTIME-002 · Pendente.** A criação implícita continua em `phase04`.

## Proveniência

- Base pública `2d8a8fe2a440ee8315c76c5e11bd9c08800ad194`. O anexo `runtime-14.7.patch` tinha SHA-256 `c0e246d4b2dd7d8661661d33958539c835711614544f40e4a97eee3d2aa15f2a`.
- `git apply --index` sobre a base pública e `git write-tree` confirmaram `8cb56891d5c9920580bd822d87bc8245fe2898b3` antes de adicionar ficheiros. É a árvore indicada para `118dd5b689f655921696b4d45d6ae8906707ece1`. O commit de revisão assenta diretamente na base pública e contém a reconstrução, as correções e esta evidência.
- Branch de revisão `review/14.8-codex-2026-12-09`. O SHA final é o do commit que contém este relatório, consultável com `git rev-parse review/14.8-codex-2026-12-09`. O protocolo usado para a matriz está em `8fe94283b2141f45e14a6b731738dbc7c5a6bd6e`.

## Resultados

| Superfície | Estado | Observação |
| --- | --- | --- |
| Protótipo Chromium | PASS | Abriu e criou um mundo em `phase04`. Importou um save genuíno de `phase03` e um atual de `phase13`. Rejeitou JSON inválido e versões inválidas de formato/configuração, preservou o mundo ativo e recuperou o save atual de IndexedDB depois de criar um novo mundo e recarregar a página. |
| CLI headless e inspect | PASS | Criação implícita `phase04`, explícita `phase13`, carregamento legado/atual e upgrade explícito `03 → 04` com entrada intacta. Workload inválido, formato ou configuração incompatível, JSON corrompido, downgrade e falta de adaptador foram recusados. `inspect` aceitou `phase12` e `phase13`. |
| CLI checkpoint e diário | PASS | Execução contínua `phase13` de 30 minutos, checkpoint 15+15 e diário 15+15 produziram os mesmos hashes de estado, scheduler e RNG. A retoma do diário partiu de um registo de replay. |
| API criação, restauro e upgrade | PASS | Default `phase04`, criação explícita `phase13`, round-trip legado/atual, upgrades `03 → 04` e `03 → 13`. Recusou workload, formato e configuração inválidos, downgrade, JSON corrompido e save com referências externas sem adaptador. As entradas foram preservadas. |
| API recuperação | PASS | Após compra real, reabertura pelo diário e pelo checkpoint confirmou um débito de 200 cêntimos, uma transação e uma unidade de pão. O mesmo ID de commit devolveu o recibo como duplicado sem mudar a cabeça do diário. Mais 15 minutos conservaram igualdade de estado, scheduler e RNG nas três execuções. |
| Workload arquivado `phase05` | PASS execução · FAIL paridade | Seed `phase05-cli-smoke`, 100 cidadãos, 240 minutos, `--stream`. A revisão histórica `00e0d66af5b8b39b6e01dd7945b04282bd73330d` reproduziu `4abc985ba2eba89a02f9bfdc1f9f1c6015c69eb9e9c1e3ea3118df893e36fad0`. O candidato antes e depois da correção chegou a 1 de setembro de 2026 às 11h00, com integridade válida e hash `0c0a6a49b1e5c9a4c07c1c5e200f8f48ff3bd83db8f3995fd4b192a54a95a374`. Os hashes do scheduler e do RNG coincidiram. A única diferença foi o campo `world.demography.settings.immigration`, presente na configuração atual. Ao retirar esse campo de uma cópia usada só para comparação, o hash completo coincidiu. |
| Notas de cobertura | NÃO EXECUTADO | O protótipo não oferece seleção explícita de workload, upgrade, downgrade ou diário. Os replays arquivados de escala e os restantes workloads históricos ficam sem verificação. |

No candidato reconstruído, a API aceitava `phase99` na criação e no restauro e devolvia `phase04`. O `inspect` recusava `phase13`. A revisão partilha a validação do catálogo entre a API e a CLI e mantém o diagnóstico anterior de `headless`. As regressões constam de [check-runtime.mjs](check-runtime.mjs).

## Reprodução

Codex Cloud, Linux x86_64, Node 24.22.3, npm 11.19.1, Git 2.56.1, Chromium 156.0.8078.79, tsx 4.23.15, Playwright 1.64.1, Vite 7.3.7 e Vitest 3.2.7. Instalação pelo lockfile com `npm ci` e cache gravável. Fixtures sintéticas com seed `bw14.8` e oito cidadãos. O ensaio de continuidade usa opções iguais entre braços. `--minutes 0` no headless pode executar tarefas vencidas no minuto corrente, pelo que a comparação usa o mesmo avanço pela API.

1. Num checkout isolado de `d8a9248824d858f3d722e8fd749bcb388612d94e`, correr `node --import tsx apps/tools/src/headless.ts --seed bw14.8 --population 8 --minutes 5 --save "$LEGACY_SAVE"` após `npm ci`. O save fica temporário.
2. No checkout da revisão, arrancar `npm run dev -- --host 127.0.0.1 --port 4178 --strictPort`. Correr `BW_BROWSER_URL=http://127.0.0.1:4178 BW_LEGACY_SAVE="$LEGACY_SAVE" node --import tsx artifacts/phases/phase-14/14.8-runtime/check-runtime.mjs`. O script contém as chamadas e opções por superfície. [Resultados sanitizados](evidence.json)
3. Na revisão histórica `00e0d66af5b8b39b6e01dd7945b04282bd73330d`, após `npm ci`, correr `node --import tsx apps/tools/src/headless.ts --seed phase05-cli-smoke --population 100 --workload phase05 --minutes 240 --stream`. Comparar `stateHash` com o [manifesto arquivado](../../phase-05/cli-and-portability.json). Para reproduzir a comparação estrutural, correr o mesmo comando nos dois checkouts com `--save` para dois ficheiros temporários e verificar a igualdade de scheduler, RNG e save após retirar o campo de imigração da cópia atual.
4. `npm run typecheck` passou. `npm test -- tests/runtime-memory06.test.ts tests/recovery09-journal.test.ts tests/journal-completion.test.ts tests/action13-boundary.test.ts` passou com 28 de 28 testes, antes e depois das correções.

O preflight 5/5 de GB e os 833 testes anteriores são evidência de origem. A bateria de escala 14.7 ficou fora desta execução.
