# Revisão externa da Etapa 14.3

**Estado em validação.** A referência da 14.2 é `c9aae2639fbb61797444c1e4bbf59358d93d3158`. O primeiro commit isolado é `722f08529dfa2dd493bc5f74abc8acd6e5b18ba6` e a candidata experimental é `f3ef873d62b53a4abad587304451ba65291a0326`. Cada braço novo grava a revisão, o hash do runtime, a configuração da sessão, o ambiente, a instrumentação, o CPU e os checkpoints confirmados. [Instruções](reproduce.md) · [Diretiva](../../../../Diretiva%20Claude%202)

## Resultados dirigidos

| Requisito | Estado | Evidência |
| --- | --- | --- |
| BW14-QUEUE-001 | VERIFIED | A política existente gera um percurso autónomo de refeição, deslocação e trabalho. Há preparação e reutilização entre decisões do mesmo ator. |
| BW14-QUEUE-002 | PARTIAL | Em 30 habitantes por três dias, a política 3 produziu bytes idênticos nas variantes computacionais 1, 3 e 5, com limpeza a meio e cache desligada. Dois restauros de sequência ativa passaram em processos novos. Falta a matriz de equivalência à 14.2. |
| BW14-QUEUE-003 | VERIFIED em prova dirigida | Alterar a oferta PNS preserva ID, ordem e decisão dos passos de trabalho independentes. Os testes cobrem elegibilidade, prioridade, deduplicação, aquisição, suspensão e as ligações entre intenções pai e filha. |
| BW14-QUEUE-004 | VERIFIED | Sob pressão de oito ações vivas, os dois restauros nas fronteiras de reconhecimento preservam o resultado da compra efetiva, com um débito e uma transferência. A poda restitui o hash de controlo. |

Em 30 habitantes por dois dias, 105 de 2.037 decisões reaproveitaram pelo menos um pedido condicional anterior. Nove decisões reaproveitaram pedidos PNS. O despacho reaproveitou 117 pedidos de aproximação preparados. A última contagem inclui aproximações preparadas na própria decisão e tem denominador separado. Os acertos da cache de janelas da 14.2 são apurados à parte. [Rastreio](sequence-trace.json)

À decisão 1.830, `npc-00028` preparou a refeição `:14`, o turno `:15` e a aproximação ao turno. Reutilizou os passos em decisões posteriores e o dispatcher usou a aproximação preparada ao admitir `:16`, filha de `:15`. A viagem iniciou no minuto 1.921 e concluiu no 1.925. O turno concluiu no 1.986. Os IDs completos e os estados estão no diário. O teste com duas dependências alterou a oferta e reavaliou um passo, preservando os passos do turno, a sua ordem e o RNG. [Rastreio](sequence-trace.json) · [Testes dirigidos](sequence-directed.log)

| População | Fronteira | Continuação | Efeito verificado | Bytes finais |
| ---: | --- | --- | --- | ---: |
| 30 | Minuto 496, `npc-00010`, `journey:4`, 1.195,05 m percorridos | Minuto 616 | Uma chegada no minuto 502 e uma tarifa de 5 cêntimos | 268.060 |
| 300 | Minuto 481, `npc-00217`, `journey:26`, estado de trânsito já confirmado | Minuto 601 | Uma chegada no minuto 486 e continuação do mesmo turno admitido | 1.959.498 |

Cada par reproduziu os SHA-256 portáteis, do RNG e do scheduler na fronteira e no fim. A cache estava vazia no restauro. Os registos conservam IDs, progresso, estado do turno e tarifa. [30 contínuo](sequence-30-prepare.json) · [30 restauro](sequence-30-replay.json) · [300 contínuo](sequence-300-prepare.json) · [300 restauro](sequence-300-replay.json)

Com 30 habitantes por três dias, o teste de cache sob política 3 confirmou admissões futuras reais de compra e trabalho em cada variante. As variantes produziram os mesmos bytes portáteis, RNG e scheduler nas três fronteiras diárias. A alteração controlada de horário confirmou que a profundidade experimental revalida o mesmo empregador antes de partir. Um pedido PNS futuro de nível 5 preservou a capacidade das ações já elegíveis. [Testes dirigidos](sequence-directed.log) · [Regressão antes](shift-before.log) · [Regressão depois](shift-after.log)

## Matriz populacional

`npm run check` passou na candidata congelada, com 788 testes em 126 ficheiros, TypeScript, validação de conteúdo e build. Numa tentativa durante a integração, dois casos de capacidade ainda usavam a implementação anterior e o runner de dia parcial atravessou uma mudança da árvore. A verificação dirigida do runner passou em árvore estável e o fluxo completo foi repetido antes do piloto. [Verificação completa](checks.log) · [Retoma de dia parcial](audit08-runner-recheck.log)

Os três braços do piloto, com 20 habitantes durante dois dias, confirmaram as mesmas três fronteiras portáteis. Cada braço terminou com 323.239 bytes e SHA-256 `05839caa4062d45ee04e99314d3644327d360b01a1a32f0b2b946a7c6b7634df`. No braço de limpeza, o minuto 1.860 reduziu de 19.970 para zero os bytes estimados da cache de sequência e o processo seguinte retomou do checkpoint. [Piloto](pilot-evaluation.json) · [Comandos do piloto](pilot-controller.log)

O preflight ligou os cinco controlos pequenos e o controlo urbano aos manifestos SHA-256 publicados pela 14.2. A configuração atual usa a mesma seed histórica e as quatro seeds suplementares da 14.2. Os resultados de 300 por seis dias e 3.000 por sete dias entram nesta revisão depois de confirmados. Até lá, a equivalência à 14.2 a essas escalas, a comparação das profundidades comportamentais e os custos comparáveis permanecem `NOT_VERIFIED`. [Preflight](archive-preflight.json) · [Reprodução](reproduce.md)
