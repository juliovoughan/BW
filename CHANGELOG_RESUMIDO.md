# Blackwater Engine — changelog resumido

Código final da Fase 06: `7559bea`. As fases anteriores conservam os seus commits e evidências originais.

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

SHA256 do TXT integral: `b3883c4d84f93cfd91e3eb4b1436549a82b44d2f0882928e4a287778f24d5e68`.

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
