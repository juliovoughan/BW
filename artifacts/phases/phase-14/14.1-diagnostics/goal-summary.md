# Blackwater Engine — Etapa 14.1

**COMPLETE — Behavioral Regression Diagnostics.** Os dois braços oficiais simularam 3.000 residentes por cinco dias na seed `phase06-endurance-v1`. Cada um confirmou 120 leituras horárias após a origem e seis checkpoints, com restauro final a reproduzir bytes, SHA-256 e conservação. O hash do início normalizado foi igual. [Manifesto oficial](official-manifest.json) · [Restauro](official-restore.json) · [Série horária](food/food-hourly-comparison.csv)

## Respostas

- **Viagens.** Os dez ensaios de 300 residentes, três dias e cinco seeds reproduziram hora a hora as contagens e hashes históricos. As 1.231 pernas adicionais de `phase13` decompõem-se em +800 compras PNS, +480 regressos a casa, +7 formação e −56 trabalho. No par oficial de 3.000, o total subiu de 43.567 para 44.852 e todo o aumento líquido veio das compras. As chegadas associadas a uma compra efetiva subiram de 5.550 para 10.661. As idas ligadas a suspensão no balcão diminuíram. [Decomposição e rastreios](travel-analysis.md)
- **Pico alimentar.** O controlo oficial `phase12` reproduziu 29.096 observações críticas no dia 4. `phase13` teve 16.077. A regra isolada de revalidação PNS, aplicada ao mesmo checkpoint `phase12`, baixou o quarto dia para 16.297. No primeiro checkout que divergiu, o mesmo NPC pagou 1.470 cents por três pães e 490 cents por um nos respetivos braços. A cotação diária por omissão concentrava unidades em menos compradores, e o efeito da sua alteração aparece em mais compras e mais unidades consumidas, com produção e volume total comprado próximos. A hipótese de dupla subtração e a atribuição exata dos mecanismos residuais continuam `NOT VERIFIED`. [Intervenção causal](checkout-findings.md) · [Cadeias observadas](food/food-linked-examples.json)
- **ARP.** O aumento mensal histórico de 18.247 falhas da Fase 11 à 12 coincidiu com 18.529 falhas repetidas adicionais. A definição do contador confirma a predominância de repetição por ator, ação, alvo e motivo percebido. Uma condição física invariável em cada repetição histórica continua `NOT VERIFIED`. O diário atual reconciliou 100% das 34.601 falhas em `phase12` e das 32.723 em `phase13`. A confirmação conjunta da falha e suspensão isolou o desfasamento de prazos num caso concreto. [Série ARP e controlo](arp-findings.md)

## Dependências operacionais e alcance

O armazenamento foi recuperado pela desmaterialização reversível de cópias rastreadas em Git, com commits fixados e fontes preservadas. Os três checkpoints históricos selecionados foram restaurados integralmente. O piloto em ambos os workloads verificou continuidade em novo processo e neutralidade da observação. O piloto dirigido testou conhecimento do vendedor, perna, stockout, retoma e pagamento único. [Disco](storage-plan.md) · [Checkpoints históricos](checkpoint-validation.md) · [Pilotos](pilot-neutral.json) · [Cena dirigida](pilot-knowledge.json)

O código da engine de produção coincide com a referência da auditoria. A regra modificada foi executada apenas nas cópias descartáveis da intervenção. A análise regista campos internos não expostos no runtime e liga os acontecimentos observáveis por intenção, recibo e tempo. Os ensaios cobrem a janela e as seeds declaradas, com séries distintas para fome armazenada e projetada. Os resultados em populações, períodos e condições fora desses ensaios ainda não foram avaliados.

`npm run check` passou com 757 testes em 116 ficheiros, TypeScript, validação de conteúdo e build. Os ensaios dirigidos de alimentação e ARP passaram. [Verificações](checks.log) · [Ensaios dirigidos](intervention-focused.log) · [Sonda ARP](arp-intervention.json)

A Etapa 14.2 aguarda autorização explícita. [Handoff](handoff-14.2.md) · [Requisitos](../REQUIREMENTS.md)
