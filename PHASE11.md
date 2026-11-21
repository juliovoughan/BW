# Fase 11 — orçamento doméstico e viagens

O workload `phase11` calcula quanto uma família pode gastar em comida, escolhe a quantidade com base em preço e validade, expira alimentos e permite uma paragem real no mercado numa viagem de trabalho ou de regresso a casa. Pode ser ativado ao iniciar a simulação ou por migração explícita. [Regras, ativação e limites](docs/HOUSEHOLD_FOOD11.md)

Na versão anterior ao complemento de lotes, o resultado mensal foi de **29.131 pernas aceites a menos (−9,4%)**, com fome crítica de 4,60% para 5,35% nas observações horárias. Essa versão completou 30 e 60 dias com 3.000 habitantes e um dia com 10.000, com restauros verificados. O modo continua opt-in.

- [Resumo e resultados medidos](artifacts/phases/phase-11/phase-summary.md)
- [Changelog curto em TXT](CHANGELOG_FASE_11.txt)
- [Reprodução e retoma dos ensaios](artifacts/phases/phase-11/continuation.md)
- [Prova das condições iniciais](artifacts/phases/phase-11/matched-initial-state.json)
- [Pacote de evidências e testes](artifacts/phase-11-evidence.zip)
- [Auditoria de contagem de viagens](artifacts/phases/phase-11/travel-counter-audit.md)

## Complemento de perecibilidade por lotes

A auditoria confirmou lotes físicos separados e encontrou uma agregação indevida no planeador de compras. A correção usa prefixos FEFO reais e preserva uma refeição acessível já escolhida pela Utility AI. O caso das 52 pernas foi reproduzido e corrigido em replay sem alterar a validade nominal, os horários ou a taxa de fome. [Complemento, testes e ensaios](artifacts/followups/phase-11-food-lots/phase-summary.md)

O novo ensaio de 3.000 habitantes completou 30 dias e o checkpoint final conservou o hash no restauro. Foram **277.492 pernas aceites**, uma redução de **2.106** face à revisão anterior da Fase 11. A fome crítica horária passou de 5,35% a 5,60%. A suíte final passou 692 testes. [Changelog curto em TXT](CHANGELOG_FASE_11_LOTES.txt) · [Série diária](artifacts/followups/phase-11-food-lots/monthly/daily-comparison.csv) · [Wetland](artifacts/followups/phase-11-food-lots/wetland-audit.md) · [Evidências em ZIP](artifacts/phase-11-food-lots-evidence.zip)

## Nova tentativa de compra e prioridades

As compras suspensas conservam a sua prioridade e voltam a competir quando o prazo vence ou há nova observação local. Os cinco níveis são partilhados pelo catálogo de ações, com o ARP elegível apenas nos níveis 4 e 5. No replay de 24 horas com 3.000 habitantes, a fome crítica horária em Wetland passou de 26,55% para 7,75%. As pernas aceites da cidade subiram de 11.889 para 12.668 nessa janela. [Changelog curto em TXT](CHANGELOG_FASE_11_RETRY.txt) · [Relatório e medições](artifacts/followups/phase-11-food-retry/phase-summary.md)
