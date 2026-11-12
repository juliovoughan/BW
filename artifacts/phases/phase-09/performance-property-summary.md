# Fase09 — experiência de validação de propriedades

**Decisão: REJEITADO para integração incondicional.** O validador operacional permanece igual ao `ef6cc74`. A experiência preserva todas as verificações e reduz apenas as alocações de pares criadas por quatro passagens de `Object.entries`. Não se declara aceleração geral nem redução geral de RAM.

Os20 workers executaram o cenário completo `phase06`, ARP ausente, seed `phase06-endurance-v1`,1440minutos em passos de60minutos. Cada processo fez aquecimento idêntico de100NPCs/240minutos. Apenas um mundo operacional existiu por worker; o original foi libertado antes da restauração do checkpoint. A comparação usa dois checkouts congelados no mesmo commit, com a alteração candidata isolada.

| População / ordem inicial | Pares independentes | CPU ref. → candidata (s) | ΔCPU | Wall ref. → candidata (s) | ΔRSS do processo |
|---|---:|---:|---:|---:|---:|
| 100 / reference | 5 | 2.597 → 2.644 | +1.82% | 1.870 → 1.901 | +2.13% |
| 1000 / reference | 3 | 20.579 → 21.513 | +4.54% | 17.172 → 19.177 | -1.63% |
| 3000 / reference | 1 | 95.577 → 84.084 | -12.03% | 92.477 → 76.673 | -7.45% |
| 3000 / candidate | 1 | 83.514 → 80.376 | -3.76% | 76.818 → 72.621 | +1.15% |

São medianas apenas dos números de pares indicados. As duas linhas de3000 são ensaios independentes, cada um com uma amostra por variante; a segunda inverte a ordem. O primeiro worker de referência de3000 teve sobreposição parcial com typecheck, registada em `performance-property-day-contention.jsonl`. Nenhum resultado desfavorável foi removido.

A candidata reduziu CPU nos dois pares de3000 (−12,03% e−3,76%), mas a mediana observada subiu1,82% em100 e4,54% em1000. O RSS em3000 desceu7,45% no primeiro par e subiu1,15% no segundo. O número de GCs baixou nas duas amostras de3000, mas a duração de GC também teve resultado misto. A dispersão, o número limitado de amostras e a carga concorrente impedem uma conclusão geral. Não se introduziu um limiar arbitrário de população para esconder os casos negativos.

Todos os20 workers passaram integridade/conservação, produziram hashes iniciais/finais e tamanhos portáteis equivalentes entre variantes e restauraram o checkpoint com o mesmo hash. Os8 novos testes do validador candidato passaram: corrupção em parcelas, projetos, chaves de propriedades/arrendamentos, mutação pública após validação bem-sucedida, rollback e conservação numa transação com vários arrendamentos.

O microbenchmark anterior de rendas (`performance-property-rent-comparison.json`) continua separado: cinco repetições por variante/população, resultado favorável em3000 e desfavorável em1000. Não mede um dia completo nem usa a mesma seed desta comparação.

As experiências de persistência também foram rejeitadas; ver `persistence-decision.json`. Um ganho em páginas selecionadas não se traduziu num benefício consistente do checkpoint/exportação completos. O `stream.ts` foi reposto na versão de referência e os patches experimentais foram conservados. Nenhum recibo ou histórico foi descartado.

Dados completos: `performance-property-summary.json`, CSV homónimo, quatro relatórios `performance-property-day-*.json` e `performance-property-day-raw.tar.gz`. As caches BCCS e CTS não foram ativadas nestes ensaios. Estes dados não substituem a resistência do novo runtime com ARP.

Para a próxima investigação: o custo quadrático da validação global repetida por renda continua presente. Qualquer solução por lotes ou versões terá de preservar validação, invalidação completa, ordem transacional, mutações públicas detetáveis e continuidade.
