# Demografia e migração — recorte da Fase 05

`WorldState.demography` é uma extensão opcional em versão 1. A instalação explícita requer a conta exterior existente; não cria dinheiro, bens ou cidadãos. Mundos anteriores sem a extensão mantêm todos os cidadãos vivos como residentes urbanos.

`isUrbanResident(world, id)` distingue residência de vida biológica e de cérebro atribuído. Um cidadão em viagem ou no exterior mantém a identidade canónica, personalidade, competências, relações, conhecimentos, memórias, objetivos, conta e inventário. Deixa de participar nas rotinas, encontros, emprego e consumo urbanos. A presença no exterior não marca o personagem como morto. Um personagem manual residente continua no cérebro individual; não existe um cérebro individual em execução para o seu estado exterior.

As alterações passam pelo mesmo resolvedor transacional:

- `demography.assess`: avaliação diária e contagem persistente de dificuldades; não clona o estado individual para consultas de leitura.
- `demography.depart`: valida o consentimento de todos os adultos, agregado comum e pagamento individual; liquida trabalho efetivo, preserva salários em atraso, interrompe objetos com efeitos parciais, devolve refeições ainda não consumidas, termina o contrato e liberta ocupação habitacional.
- `demography.return`: reserva capacidade habitacional real e paga nova viagem. A casa contratada pelo jogador conta como ocupada mesmo que a lista legada de residentes contenha apenas NPCs.
- `demography.arrive`: conclui a viagem uma única vez após o prazo. Um viajante morto nunca recupera atividade ou ocupação habitacional.

As viagens e reservas são persistentes e retomadas pelo scheduler central. Alterações rejeitadas não cobram passagens nem libertam emprego/casa parcialmente. Obrigações financeiras não são apagadas: o motor de migração retoma a tarefa original de despesas após o regresso, incluindo cobranças pendentes segundo as regras do motor de emprego. A propriedade de um imóvel não é transferida automaticamente por emigrar; ocupação e propriedade são estados diferentes.

O motor partilhado usa pressão de fome persistente, acesso real a alimento e capacidade de pagamento, emprego/salários em atraso, saúde, segurança e vínculos sociais. Há período inicial de tolerância, avaliações em dias distintos, custo, duração e limite de partidas por revisão. Uma fome temporária ao acordar, com comida acessível, não equivale automaticamente a uma crise. A decisão de regresso exige vagas habitacionais, oportunidades e disponibilidade alimentar observadas. Nenhuma decisão garante equilíbrio ou recuperação económica.

## APIs da simulação

`simulation.demography.depart(actorIds, consentIds?, cause?, destination?)` e `.return(actorIds, homeId, consentIds?)` usam as mesmas regras transacionais da decisão autónoma. `.inspect()` devolve uma cópia; não altera RNG, relógio ou agendamento. O caller das APIs assume a decisão/consentimento indicado; o comando central exige uma lista coerente de adultos consentindo.

## Limitações explícitas

O regresso de emigrantes conhecidos é a primeira entrada funcional. A imigração de identidades inteiramente novas está **PENDENTE**: exige criação atómica de contas, perfis, desenvolvimento, IA e índices derivados com recursos exteriores explícitos. Não se clonam residentes nem se concedem recursos para simular chegadas.

Os dados completos do emigrante continuam no estado persistente único. A sua simulação urbana está inativa, mas ainda não há arquivo exterior individual compactado nem modelo de rendimento, consumo ou decisões pormenorizadas fora da cidade. A avaliação de regresso é agregada. Não há venda de propriedades, sistema geral de arrendamentos, migração de menores ou fiscalidade municipal nesta extensão. Agregados podem dividir-se conforme as decisões e a capacidade financeira dos adultos; partilhar uma casa não inventa parentesco.

Os testes em `tests/demography05.test.ts` exercitam continuidade, conservação, alterações de procura/emprego/habitação, crise com cidadãos sem capacidade de mudança, perda de trabalhador essencial, morte em viagem, reservas, interrupções e obrigações reais.

## Complemento: novas identidades

Admissão paga, reserva de habitação/emprego e viagem inbound agora funcionam pelo mesmo resolvedor. `DemographyEngine.admit` e `configureImmigration` expõem os contratos; novos mundos phase05 usam política limitada, e saves anteriores exigem ativação explícita. Componentes, coortes, óbito em trânsito e perda da oferta são testados. Ver docs/PHASE05_COMPLETION.md e artifacts/followups/phase05-completion.
