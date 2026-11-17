# Fase 09 — atribuição de referências dos checkpoints aos dias 0, 7 e 15

Auditoria **somente de metadados**, sobre a fonte final `49f494c` / runtime `be00288d…08cd`. A seleção usa a cadeia confirmada do runner. Não foi carregado qualquer mundo nem aberto um blob de payload. Os SHA256 dos três manifestos e os seus tamanhos, épocas e totais de referências coincidem com os registos de gravação.

| Dia | Save portátil confirmado (B) | Referências totais (B) | Referências únicas (B) | ARP atribuível (B) | Ledger + recibos atribuíveis (B) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0 | 13.403.579 | 13.403.527 | 13.403.527 | não isolável na página mista | não isolável na página mista |
| 7 | 79.988.781 | 79.990.584 | 79.990.584 | 7.056.098 | 37.833.592 |
| 15 | 136.616.746 | 136.620.792 | 136.620.792 | 6.896.934 | 85.369.956 |

No dia 15. o componente ARP explicitamente isolado ocupa **6.896.934 bytes de referências (5.048%)**; ledger + recibos de desenvolvimento ocupam **85.369.956 bytes (62.487%)**. São proporções das referências de segmentos. não da RAM nem uma atribuição exata dos bytes do JSON portátil.

## Caminhos maiores no dia 15

| Caminho explícito | Bytes de referências | Páginas únicas |
| --- | ---: | ---: |
| `world.transactions` | 49.048.078 | 1211 |
| `world.life.development.receipts` | 36.321.878 | 2889 |
| `world.society.actors` | 30.441.102 | 59 |
| `world.recovery.actors` | 6.896.400 | 14 |
| `world.citizens` | 4.430.889 | 12 |
| `world.life.development.actors` | 1.790.020 | 12 |
| `world` | 1.388.828 | 7 |
| `world.mobility.journeys` | 1.119.863 | 8 |
| `world.society.facts` | 853.516 | 13 |
| `scheduler.tasks` | 810.918 | 12 |
| `world.life.profiles` | 792.154 | 12 |
| `world.property.leases` | 775.553 | 12 |

## Interpretação e limites

- As páginas `record-page-mixed` podem conter vários campos pequenos; o manifesto só permite atribuição ao seu antepassado explícito. No dia0 o ARP não tem nó dedicado, pelo que os seus bytes não são isoláveis por esta análise.
- Ocorrências incluem referências repetidas. Bytes únicos deduplicam hashes apenas dentro do checkpoint selecionado. Páginas partilhadas entre caminhos têm contabilidade separada no JSON; não somar colunas de bytes únicos como armazenamento exclusivo.
- As referências não incluem a mesma pontuação/topologia do JSON reconstruído. Retenção de checkpoints anteriores, manifestos, alocação física do filesystem e buffers não são estimados por estes valores.
- Não é uma medição de velocidade nem prova de fuga de memória. A dominância do histórico financeiro não autoriza apagar recibos necessários à idempotência.
- O ensaio principal permanece em execução; estes três pontos não certificam30dias.

[Dados, checksums, proveniência e fonte reproduzível do analisador](page-attribution-day15.json). Auditoria de metadados: 207.68 ms de parede / 198.39 ms de CPU do processo, separados dos custos da engine.

Foram ainda executadas quatro verificações pequenas de metadados: todos os tipos de referência com hash partilhado, rejeição de hash de manifesto incorreto, rejeição de total do writer incorreto e rejeição de tamanhos contraditórios para o mesmo hash. Todas passaram; não contam como testes adicionais da suíte da engine.
