# Blackwater Engine — changelog resumido

Runtime final da Fase 07: `999fc2f`. As fases anteriores conservam os seus commits e evidências originais.

Este resumo é uma versão leve para leitura. O relatório integral reúne os logs e dados originais e pode ser demasiado grande para abrir na interface. Os relatórios históricos originais foram preservados; o TXT consolidado atualizado está no [ZIP completo](artifacts/changelog-completo.zip).

Os totais são de cada execução final; não devem ser somados como testes diferentes.

## Fase 01 — Fundação determinística e protótipo costeiro

Testes: **98/98 aprovados**, em 9 ficheiros.

- Projeto TypeScript estrito, Vite, PixiJS e Vitest; simulação independente da renderização.
- Relógio lógico, RNG por streams, resolvedor atómico, event bus e scheduler adaptativo com persistência.
- População adulta persistente, três cérebros, rotinas, salários conservativos e arquivo de morte.
- Cinco regiões, calendário, clima/ambiente simplificado e narrativa JSON validada.
- Protótipo isométrico, teclado/ponteiro, IndexedDB, ferramentas headless e benchmarks até 10.000 cidadãos.
- Regressões de navegação na margem sul, preservação de memórias e validação de saves incluídas nos testes.

## Fase 02 — Vida, economia, objetos utilizáveis e criação por cenários

Testes: **141/141 aprovados**, em 13 ficheiros.

- Stocks finitos, compras atómicas, produção por receita, abastecimento pago e preços por disponibilidade.
- Candidaturas, contratação e demissão, salários por turno e despesas recorrentes com dívida preservada.
- Objetos com reserva exclusiva, ações temporais, efeitos, interrupção e save/load durante utilização.
- Criação adulta com aparência, quatro cenários e um traço livre adicional; dois desafios económicos executáveis.
- Migração explícita de saves originais, preservando jogador, dinheiro, relógio e RNG.
- NPCs consomem comida real; desafios e traços mantêm contadores independentes da compactação do log.
- Bancada Vida para playtest e ensaio de oito dias com replay e conservação de dinheiro/pão/farinha.

## Fase 03 — Evolução das personagens: personalidade, reputação e habilidades

Testes: **205/205 aprovados**, em 20 ficheiros.

- 7bf9bb3 feat: add persistent personality local reputation and learned skills
- d8a9248 perf: avoid cloning the scheduler queue for development lookups

## Fase 04 — Sociedade autónoma, objetivos e otimização populacional

Testes: **236/236 aprovados**, em 30 ficheiros.

- 0ea1832 feat: integrate autonomous society goals profiling and persistent freight
- 8379857 fix: bound endurance verification memory and cover social continuity
- 8b2223f test: verify streamed save hashes for numeric receipt identifiers
- 0e8e7dd docs: record endurance limits and diagnose regional food production

## Fase 05 — Economia viva, migração e persistência escalável

Testes: **287/287 aprovados**, em 39 ficheiros.

- d678dcb feat: add live food economy migration and bounded checkpoint persistence
- 95a6c65 fix: bound normalized verification hashing by streaming all fields
- 00e0d66 fix: synchronize derived business indexes at decision boundaries

## Complemento da Fase 05 — estado atual

**326 testes aprovados em 45 ficheiros**, TypeScript, conteúdo e build aprovados.

- Admissão de novos adultos financiada pelo exterior, com viagem e reservas de habitação/emprego.
- Journal de lotes confirmados com recuperação, deduplicação, consolidação e proteção de escritas concorrentes.
- Histórico financeiro de NPCs em armazenamento, com consulta paginada e exportação completa; transações necessárias aos desafios do jogador são preservadas.
- Integração dos novos cidadãos nas coortes de população, competências e objetivos.
- Checkpoints otimizados e correção da cache de leituras concorrentes.
- Cinco verificações adicionais em Chromium com IndexedDB real.

### Verificações prolongadas

- 300 cidadãos por 30 dias: estado final completo igual no modo quente e no modo com histórico arquivado/journal. 35.667 transações externas e 46 ativas.
- 3.000 cidadãos por três dias: mesma equivalência, com 47.768 transações externas e 34 ativas.

### Desempenho e limites

- No mesmo fixture grande, o checkpoint mediano passou de 50,18 s para 4,78 s.
- O pico de RSS aumentou nesse cenário; não se declara redução universal de RAM.
- O histórico frio implementado é financeiro. Dados sociais e outros dados operacionais continuam ativos.
- O journal confirma lotes; não grava automaticamente cada comando interno.
- Recolha automática de blobs antigos e certificação em Android real continuam fora do escopo validado.

Ver [APIs e comandos](docs/PHASE05_COMPLETION.md) e [medições completas](BENCHMARKS.md).

## Relatório integral

O ZIP contém o TXT completo, este resumo e instruções. Extraia o ZIP antes de abrir o TXT num editor local. Os logs das fases antigas e das tentativas falhadas permanecem incluídos.

SHA256 do TXT integral no ZIP: `9abe1c6942fc0a0f88496b094e8f774b612534a337aa0063d1e0945483fc5753`.

## Fase 06 — Memória, indústria, propriedades e mobilidade

Testes: **398/398 aprovados**, em 57 ficheiros; TypeScript, conteúdo e build aprovados.

- Orçamento real de operações de memória, backpressure, leitura seletiva e exportação portátil completa em fluxo.
- Arquivo financeiro frio e biografias mornas concluídas, com obrigações preservadas.
- Produção finita cereal/trigo/farinha/pão e madeira/materiais; trabalho, equipamento, preços e compras B2B reais.
- Rendas, dívidas, propriedade, mudança residencial, casas e ampliação de instalações com custos e materiais.
- Viagens de pessoas e mercadorias com tempo, tarifa, capacidade, atrasos e save/load.
- Invalidação industrial seletiva e correção da fila de rendas de saves históricos; protótipo visual anterior preservado.
- 300 cidadãos/30 dias: hot, tiered e retoma com igualdade integral. Cidade inicial de 3.000/15 dias: checkpoint e leitura exata verificados; 2.856 residentes finais. Recuperação curta de 3.000 por três trajetórias também idêntica.
- Chromium desktop/viewport móvel e IndexedDB: 14 verificações aprovadas. Android real não foi testado.

**Limites importantes:** 2.670/2.856 residentes com fome ≥90 no snapshot final do ensaio maior; resposta alimentar ainda parcial. 10.000 excedeu 600 s e ficou incompleto. 3.000/30 e /90 dias não foram executados. SoA e cópia seletiva ficaram como experiências rejeitadas para integração. A redução de atualizações não demonstrou ganho de tempo geral nem redução geral de RSS.

Código: `87eda19` → `48e4efd` → `7559bea`. Detalhes: [resumo da fase](artifacts/phases/phase-06/phase-summary.md), [benchmarks](BENCHMARKS.md), [relatórios completos](artifacts/phases/phase-06/verification-summary.json).

## Fase 07 — Recuperação económica, CTS e caches persistentes

Testes: **504/504 em 68 ficheiros**; TypeScript, conteúdo e build aprovados. Chromium: **8 verificações IndexedDB + 7 desktop/móvel**, sem criar nova UI.

- Diagnóstico real da crise alimentar e correções de materiais, imports pagos finitos, frete e necessidades em abrigo seguro.
- Dia 15 comparável: fome ≥90 de 2.670/2.856 (93,49%) para 213/2.968 (7,18%). Recuperação parcial, sem garantia de prosperidade.
- Runner retomável, checkpoints confirmados, hashes completos e classificação de tentativas. 300/30 dias contínuo e retomado com 31 hashes iguais; 3.000/30 dias e 10.000/1 dia concluídos, com readback final.
- CTS experimental e Turn/World Cache persistentes, limitadas e descartáveis. Apagar as caches não altera o mundo nos workloads testados.
- 1.084 comparações canónicas exatas; CPU piorou nas medições repetidas. CTS permanece **desligado por padrão**; não se declara ganho geral de CPU/RSS.
- Planos completos, decisões aleatórias preparadas genéricas, 3.000/90 dias e Android real continuam pendentes.

A falha anterior de 10.000 por limite de tarefas e os resultados desfavoráveis permanecem nos relatórios. Ver [TXT leve desta fase](CHANGELOG_FASE_07.txt), [resumo técnico](docs/PHASE07.md) e [evidências](artifacts/phases/phase-07/phase-summary.md).

O ficheiro raiz `CHANGELOG_E_TESTES.txt` é um índice leve. Todos os dados de testes das fases e complementos estão no TXT integral dentro do [ZIP completo](artifacts/changelog-completo.zip); extraia-o para abrir num editor local. Os relatórios históricos originais também permanecem no repositório.

## Fase 08 — auditoria profunda de 60 dias

Auditoria concluída de **3.000 habitantes/60 dias**, sem novas mecânicas ou alteração de regras. **517/517 testes em 73 ficheiros**, tipos/conteúdo/build aprovados. São 61 fronteiras e 1.441 leituras horárias; recuperação final e continuações 10→11/50→51 exatas.

A fome combina stock, perigo, sono/horários e uma cauda monetária com tentativas falhadas durante semanas. O custo de persistência domina a degradação total: CPU 137,11 min, parede 127,09 min, RSS máximo 5.001,95 MiB; save 13,4→370,9 MB. Ledger e recibos são 85,82% das páginas finais. Não se provou um leak geral.

[TXT curto desta fase](CHANGELOG_FASE_08.txt), [índice dos sete relatórios](docs/PHASE08.md) e [pacote completo da auditoria](artifacts/phase-08-audit.zip). A Fase 08 mantém JSONL.gz/JSON/CSV separados e não gera outro TXT gigante. O ZIP anterior contém o histórico 01–07 preservado. Recomendações para a Fase 09 ainda não implementadas.

## Fase 09 — recuperação adaptativa após falhas importantes

ARP opcional para ações dos níveis 4 e 5, subobjetivos limitados, backoff por condição/alvo e reativação por informação legítima. Compras, contratação, viagens, salário e refeições usam os serviços reais. Foram corrigidas regressões de recuperação e restauro interrompido; não foi adotada uma otimização geral de CPU/RAM.

[TXT curto da fase](CHANGELOG_FASE_09.txt) e [implementação, testes e limites](PHASE09.md).

Suíte final de 615 testes aprovada. Resistência de 3.000 habitantes por 30 dias e stress de 10.000 por um dia aprovados.

## Fase 10 — necessidades preditivas e despensa

O workload `phase10` permite comprar e guardar uma reserva alimentar, comer fora do horário comercial e pedir recuperação ao ARP quando uma falha real impede o abastecimento. Uma colisão entre o ARP e a conclusão da refeição foi reproduzida e corrigida. Passaram **638 testes em 95 ficheiros**, TypeScript, catálogos e build. [Changelog curto](CHANGELOG_FASE_10.txt) · [Índice técnico](PHASE10.md) · [Relatório da fase](artifacts/phases/phase-10/phase-summary.md)

Passaram 3.000 habitantes por 30 dias e 10.000 por um dia, com restauros verificados. A fome ≥90 observada por hora passou de 8,89% para 4,60% no A/B mensal. O consumo das 21h às 7h passou de 1.535 para 45.507 unidades, com mais viagens e um save 13,5% maior. [Pacote de evidências](artifacts/phase-10-evidence.zip)

## Fase 11 — orçamento doméstico, validade e viagens

O workload `phase11` limita compras pela verba disponível após despesas obrigatórias, roda lotes pela validade e permite paragens físicas numa viagem já prevista. Passaram **674 testes em 102 ficheiros**, TypeScript, catálogos e build. [Changelog curto](CHANGELOG_FASE_11.txt) · [Relatórios e reprodução](PHASE11.md)

Passaram 3.000 habitantes por 30 e 60 dias e 10.000 por um dia, com restauros verificados. No par mensal, as viagens caíram 9,4% e a fome crítica horária passou de 4,60% para 5,35%. O modo continua opt-in. [Pacote de evidências](artifacts/phase-11-evidence.zip)

### Complemento de perecibilidade por lotes

O planeador passou a calcular cobertura com o prazo de cada lote e a deixar uma refeição própria disponível terminar antes de procurar mais comida. O replay do ciclo casa–mercado reduziu o caso de 52 pernas a uma ida após a refeição. Passaram 692 testes, TypeScript, conteúdo, build e o novo ensaio de 3.000 habitantes durante 30 dias. O ensaio registou 277.492 pernas aceites, 5,60% de fome crítica horária e 12.731 porções expiradas. [Changelog curto](CHANGELOG_FASE_11_LOTES.txt) · [Pacote de evidências](artifacts/phase-11-food-lots-evidence.zip)
