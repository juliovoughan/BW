# 14.1 — Preflight de armazenamento

Antes da operação, o overlay tinha 55.472.128 B disponíveis. O cgroup dispõe de 8 GiB e a tmpfs é volátil. `/mnt`, `/media`, `/workspace/shared` e o checkout estão no mesmo overlay. A consulta do ambiente Cloud não revelou um volume persistente adicional. A tmpfs fica reservada a pequenas operações transitórias.

Entre os maiores consumidores estão os resultados originais de 11 (5.266 MiB), 09 (3.623 MiB), 07 (3.435 MiB), 08 (3.144 MiB), 12 (2.684 MiB) e 10 (2.290 MiB), segundo `du` em MiB. Estas raízes contêm evidência e checkpoints. Foram encontradas, em paralelo, cópias de trabalho de artefactos já rastreados, em intervalos de 52–319 MiB por worktree auxiliar. As instalações históricas apontam por symlink para a árvore ativa, pelo que não são fonte de espaço replicado.

## Operação proposta e registada antes da execução

Aplicar checkout esparso apenas a `artifacts/` em worktrees auxiliares explicitamente listados no manifesto. Antes de cada alteração, confirmar que a árvore `artifacts/` coincide com o índice e tem zero ficheiros alterados, staged, ignorados ou não rastreados. Fixar o commit em `refs/phase14/archive/<nome>` e confirmar que os objetos de evidência são legíveis no armazenamento Git partilhado. Preservar os outros ficheiros, alterações nos fontes, resultados históricos independentes, anexos e o checkout ativo. A operação apenas deixa de materializar estas cópias rastreadas. A ordem privilegia worktrees que partilham a mesma revisão, mantendo uma cópia local plena nas revisões mais repetidas.

A evidência original pode ser lida com `git show refs/phase14/archive/<nome>:artifacts/<ficheiro>`. Para restaurar a materialização local quando houver espaço usar `git -C /workspace/<nome> sparse-checkout disable`. Nenhum conteúdo fonte ou histórico será apagado pelo procedimento. O alvo para o novo destino persistente é abrir pelo menos 3 GiB antes do piloto e confirmar novamente os 2 GiB mínimos antes do replay oficial. [Matriz de armazenamento](../TEST_MATRIX.md)

## Resultado

A operação confirmou o conteúdo rastreado e fixou 15 referências Git. O volume persistente ficou com **3.298.938.880 B livres (3,07 GiB)**. O checkout ativo, os diretórios independentes dos ensaios e os slots ficaram preservados. Uma leitura após a operação confirmou acesso a um relatório pela referência fixada. O destino planeado para ficheiros volumosos é `/workspace/phase14-runs/14.1`, fora dos artefactos de histórico do Git. [Alvos](storage-targets.txt) · [Referências](storage-pins.txt) · [Log](storage-preflight.log)

## Margem para a intervenção após o replay oficial

O replay completou os dois braços, com 591 e 531 MiB por diretório. Com 2.051.436.544 B livres, voltamos a aplicar a mesma operação reversível a três cópias rastreadas, antes de abrir a intervenção. Os alvos adicionais são `/workspace/blackwater09-guard-candidate`, `/workspace/blackwater-phase11-baseline` e `/workspace/blackwater-phase10-baseline`. Os mesmos critérios de Git limpo e objetos de origem legíveis são verificados. Os novos dados de replay e as fontes permanecem nos seus diretórios.

Após fixar as três referências e retirar a materialização duplicada, ficaram disponíveis 2.860.351.488 B (2,66 GiB). As fontes da intervenção mantêm os mesmos hashes. [Referências](storage-pins.txt) · [Log](storage-preflight.log)
