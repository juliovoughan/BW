# Fase 11 — orçamento doméstico e viagens

O workload `phase11` calcula quanto uma família pode gastar em comida, escolhe a quantidade com base em preço e validade, expira alimentos e permite uma paragem real no mercado numa viagem de trabalho ou de regresso a casa. Pode ser ativado ao iniciar a simulação ou por migração explícita. [Regras, ativação e limites](docs/HOUSEHOLD_FOOD11.md)

O resultado mensal foi de **29.131 pernas aceites a menos (−9,4%)**, com fome crítica de 4,60% para 5,35% nas observações horárias. Passaram 3.000 habitantes por 30 e 60 dias, e 10.000 por um dia, com restauros verificados. O modo continua opt-in.

- [Resumo e resultados medidos](artifacts/phases/phase-11/phase-summary.md)
- [Changelog curto em TXT](CHANGELOG_FASE_11.txt)
- [Reprodução e retoma dos ensaios](artifacts/phases/phase-11/continuation.md)
- [Prova das condições iniciais](artifacts/phases/phase-11/matched-initial-state.json)
- [Pacote de evidências e testes](artifacts/phase-11-evidence.zip)
- [Auditoria de contagem de viagens](artifacts/phases/phase-11/travel-counter-audit.md)

## Complemento de perecibilidade por lotes

A auditoria confirmou lotes físicos separados e encontrou uma agregação indevida no planeador de compras. A correção usa prefixos FEFO reais e preserva uma refeição acessível já escolhida pela Utility AI. O caso das 52 pernas foi reproduzido e corrigido em replay sem alterar a validade nominal, os horários ou a taxa de fome. [Complemento, testes e ensaios](artifacts/followups/phase-11-food-lots/phase-summary.md)
