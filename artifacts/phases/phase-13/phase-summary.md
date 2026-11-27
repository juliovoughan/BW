# Blackwater Engine — Fase 13

O workload `phase13` conserva a execução admitida e os compromissos no save. O cache descartável contém janelas futuras de trabalho, geradas a pedido a partir dos contratos. O planeador pode preparar 1, 3 ou 5 janelas sem avançar o relógio, criar IDs de ação ou consumir RNG canónico. A fila elimina resultados antigos dispensáveis e conserva os que ainda são referenciados. [Fronteira canónica](canonical-derived-map.md) · [Cache e limites](cache-schema.md)

A ordem de deslocação do jogador em `phase13` usa a viagem persistente. O teste de compra guarda e restaura um filho de aproximação em curso, preserva o ID da viagem e aplica uma única compra e um único débito. Contratação, conselho, encontros autónomos, arrumação doméstica e outras ordens do jogador continuam nos serviços existentes. [Testes de execução](cache-reset-tests.md) · [Percursos de execução](legacy-paths.md)

## Ensaios de população

Os 30 casos usam exclusivamente 300 habitantes, três dias e cinco seeds. Foram comparados `phase12`, `phase13` com profundidades 1, 3 e 5, limpeza do cache quente durante o percurso e uma variante de cache quente desativado. Em cada seed as variantes da Fase 13 chegam ao mesmo hash canónico e reproduzem as 72 observações horárias de população e fome. Os estados iniciais comparados entre fases coincidem depois de excluir o seletor do workload e a antiga parametrização da profundidade. O reinício com armazenamento Node foi verificado num teste dirigido. [Equivalência](cache-equivalence.json) · [Comparação bruta](planning-depth-comparison.json) · [Estado inicial](matched-initial-state.json) · [Teste de reinício](../../../tests/action13-cache.test.ts)

| Métrica | Fase 12 | Fase 13 com profundidade 3 |
| --- | ---: | ---: |
| Save portátil mediano | 4.382.430 B | 3.935.226 B |
| Bytes medianos atribuídos a resultados terminais | 567.441 | 58.948 |
| CPU mediano dos avanços | 26,32 s | 24,84 s |
| Mediana do RSS máximo por processo | 361,24 MB | 349,63 MB |
| Mediana dos p95 dos avanços de 60 minutos | 902 ms | 893 ms |
| Pernas com primeiro progresso físico, soma das seeds | 6.917 | 8.148 |
| Leituras horárias com fome ≥90 | 1.027/108.000 | 1.048/108.000 |
| Falhas do ARP | 1 | 0 |

O save mediano ficou 10,2% menor e o total mediano de bytes da fila caiu de 638.784 para 97.283. A comparação é de cinco cenários distintos com uma medição por variante. O CPU da Fase 13 com profundidade 3 ficou acima do controlo em três dos cinco pares. Os tempos incluem o custo dos observadores dentro dos avanços e houve ensaios independentes em paralelo. A carga de 3.000 habitantes da Fase 12 serve de referência para atribuição de bytes. A Fase 13 foi avaliada na escala de 300. [Save histórico](save-byte-attribution.json) · [Métricas dos ensaios](performance.json)

Nas profundidades 1, 3 e 5 o número mediano de reconstruções foi de 483, 240 e 148, com CPU mediano de 26,09 s, 24,84 s e 25,19 s. Após limpar o cache quente, a primeira hora lógica recompôs entre 132 e 141 planos, com mediana de 4,36 ms medida dentro do planeador. O microteste em disco persistiu de 269.579 a 285.945 bytes por seed no instante inicial. [Comparação por seed](comparison.csv) · [Armazenamento](persistent-cache-volume.json)

## Alimentação e retomas

No balcão, pedidos qualitativos do PNS recalculam o défice com lotes disponíveis, horários e turno atuais. O teste de necessidade de três porções conservou a cotação em três enquanto duas porções só existiam como plano. Após uma aquisição real, a cotação caiu para duas. O cenário de escassez com a regra da Fase 12 cotava três pães, e o novo contrato comprou um no mesmo caso. Os três dias acordados deixam o pico histórico do dia 4 fora da janela. [Investigação alimentar](pns-coverage-investigation.md)

A compra suspensa e a memória do ARP podem confirmar juntas o prazo de uma falha observada. Na auditoria histórica, o aumento de 18.247 falhas entre Fases 11 e 12 ocorreu juntamente com mais 18.529 falhas repetidas. Como o histórico é limitado, apenas 64,7% das falhas da Fase 12 puderam ser classificadas com os dados retidos. Os ensaios novos registaram poucas falhas, com uma regressão dirigida a confirmar a retoma no balcão. [Auditoria do ARP](arp-investigation.md)

## Validação final

`npm run check` passou com 757 testes em 116 ficheiros, TypeScript, validação de conteúdo e build. A matriz final usa o runtime `545c0c1`, que rejeita uma janela incompatível com o contrato mesmo quando a entrada tem formato e chave válidos. Os dados anteriores à proteção ficaram arquivados separadamente. [Log final](checks.log) · [Regressão da janela inválida](cache-semantic-validation.md) · [Medições anteriores à proteção](pre-hardening/performance.json)

`phase13` fica opt-in. Estender o cache a roteamento e a outros tipos de plano, migrar os percursos restantes e medir o comportamento do quarto dia são trabalhos em aberto. [Modo padrão](default-workload.md) · [Recomendações](recommendations-phase14.md)
