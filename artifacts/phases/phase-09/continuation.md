# Continuação da Fase 09

Atualização: 2026-11-13. Runtime v2 congelado em `8d6742e1287bcc26cc8d8d34be49ac891097f505`, fingerprint `35ffb74d90732afeeefc0934dfa2670c01c8984b80fd9eca66ebc5c3095a3e88` (184 ficheiros). Não alterar regras durante o ensaio; qualquer correção necessária exige outra revisão/evidência distinta.

Verificação v2: 605 testes / 87 ficheiros, TypeScript, conteúdo e build aprovados; evidências `checks/final-v2-regression.*` e `validation-v2.json`. ARP apenas nos níveis 4/5; não há novo gráfico ou mecânica económica. As experiências de otimização ficaram rejeitadas; não declarar aceleração geral.

## Ensaio principal v2

Diretório: `/workspace/blackwater09-runs/main-3000-v2-30d`. Seed `phase06-endurance-v1`, workload `phase09`, população inicial 3.000, alvo 30 dias, CTS/BCCS/journal não instanciados. Heap 5120 MiB, container 8 GiB e quota 2 CPUs. Confirmar `progress.json` antes de cada continuação; o processo não continua depois de o ambiente terminar.

A primeira execução usa `--max-blocks 1`. Em seguida, se o último dia for inteiro: seis blocos até dia 7; dez até 17; dez até 27; três até 30. Usar supervisão e um processo grande de cada vez:

```sh
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase07-endurance-supervisor.ts --worker-script phase09 --directory /workspace/blackwater09-runs/main-3000-v2-30d --resume true --max-blocks 6 --hard-timeout-ms 3600000
```

Ajustar apenas max-blocks conforme o progresso confirmado, sem editar o manifesto. Se existir fronteira parcial após interrupção, contar os próximos limites diários até ao alvo. Não somar os dias de v1 aos de v2.

O ensaio v2 de 1.000/1 dia passou em `/workspace/blackwater09-runs/main-1000-v2-1d`; o hash final é `21888944e298462844cb9f5970ea7157f6c3760dccfa411ffff3b173de018c67`, igual ao primeiro dia v1, onde não havia falhas ARP. Isso não prova equivalência futura das regras corrigidas.

## Restante validação autorizada

1. Aguardar e verificar primeiro dia v2 de 3.000 (âncora v1 esperada `297f293cabb383751b8427c6bd7f9ba1dfd1492574731171f616137d1a424dca`). Antes de retomar os blocos longos, executar comparações curtas v2 em processos separados se houver orçamento; manter os resultados v1 já existentes claramente identificados.
2. Completar 3.000/7 e 3.000/30 com hashes diários e checks de integridade. Reabrir um checkpoint intermédio e comparar continuação com a fronteira original usando o replay existente (ferramentas `tools/audit/phase08-replay.ts` são genéricas; saída sempre na Fase09).
3. Executar 10.000/1 dia, somente após os menores: novo diretório, mesmo runner, limite explícito de controlador; não atribuir OOM sem diagnóstico. Nunca dois mundos grandes simultaneamente.
4. Comparar um dia adicional do checkpoint histórico real de 60 dias da Fase08, em dois processos sequenciais on/off, com `tools/benchmark/phase09-historical.ts`. Diretório original somente leitura; IDs focais `npc-00213` e `npc-00249`. Saídas separadas v2.
5. Agregar relatórios com `python3 -B tools/report/phase09.py --directory ... --output-directory artifacts/phases/phase-09/run-data-v2`; gráficos opcionais via `phase09-plots.py`. Sem hidratar mundos para relatórios.
6. Atualizar documentação com resultados reais, criar `CHANGELOG_FASE_09.txt` leve e pacote de evidências, registar commit estável. As fases01–08 e os seus manifests são imutáveis. Não incluir dezenas de saves gigantes no changelog.

## Histórico preservado

V1 commit `da2b19c`, fingerprint `987fc8aba10ce96e98c08cc02b3205bef6b1c112e1edf9221f33d9e03f16dfa4`. Diretório `/workspace/blackwater09-runs/main-3000-30d` ficou `EXTERNALLY_INTERRUPTED` por cancelamento intencional para correções, com 4 dias e 5 horas confirmados (clock6480, hash `0af9f334b5ba9bbc8f1196437c741e8d382e1291bf0de4739043cd946a600045`). Fonte v1 congelada em `/workspace/blackwater-phase09-v1`; retoma dessa tentativa só nesse checkout/fingerprint. Não é falha de integridade nem um ensaio de 30 dias concluído.

As três correções v2: reiniciar sequência de backoff após objetivo resolvido mantendo memórias; distinguir causa não observada (`UNKNOWN_FAILURE`) de falta estrutural de fornecedores; limitar actorIds a personagens reais (estabelecimentos confundiam a atribuição do observador histórico). EventBus FIFO estava correto. Consumo canónico v1 continua válido; heurísticas de refeições pagas v1 têm limitação documentada. Observador focal não foi alterado.

Experiências de propriedades/persistência e guardas: patches e resultados negativos preservados. O guard privado teve elegibilidade financeira zero no checkpoint e um par mais lento (+28,67% CPU); não foi integrado.
