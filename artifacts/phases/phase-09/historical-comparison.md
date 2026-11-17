# Um dia com os dois cidadãos da auditoria histórica

Ao retomar o dia 60 da Fase 08, npc-00213 e npc-00249 tinham fome 100, caixa zero, nenhum emprego e nenhum alimento próprio. A primeira tentativa de refeição falhou dez minutos depois, no minuto 86.830. Com o ARP desligado, **cada um completou 47 tentativas falhadas** nas 24 horas. Com o ARP ligado, **cada um completou uma**. O planeador conservou o objetivo de comer e registou a falta de fundos, com o emprego como bloqueio. Ambos terminaram com fome 100, caixa zero, sem emprego e sem refeições. A janela terminou sem um subobjetivo ativo para estes dois cidadãos.

| Medição na cidade | ARP desligado | ARP ligado |
|---|---:|---:|
| Falhas de refeição detetadas pelo observador de rotina | 9.281 | 2.530 |
| Unidades consumidas no contador canónico | 5.943 | 5.950 |
| Unidades alimentares produzidas | 6.104 | 6.110 |
| Empregados às 07h finais | 1.820 | 1.850 |
| Residentes com fome ≥90 às 07h finais | 876 | 874 |
| Fome média às 07h finais | 79,722 | 79,705 |
| CPU de todo o processo | 294,36 s | 336,38 s |
| Pico RSS do processo | 3,58 GB | 3,88 GB |

Nos dois percursos, a cidade terminou com 3.000 residentes. Houve sete consumos adicionais e dois residentes a menos com fome ≥90 na execução com o ARP. O seu contador interno registou 6.280 avaliações filtradas e três recuperações concluídas. As contagens de consumo vêm da diferença nos totais canónicos do início e fim de cada percurso.

Cada processo verificou o mesmo checkpoint original de 370.947.442 bytes antes da ativação. Os ensaios decorreram em sequência, primeiro desligado e depois ligado, com a revisão operacional 49f494c, e cada um validou a integridade e a conservação. A CPU total subiu 14,27 % neste par, incluindo carga, verificações e exportações. Uma medição por configuração deixa a variabilidade entre execuções por estimar.

[Comparação estruturada com hashes](historical-comparison.json) · [Execução desligada](historical-final-off.json) · [Execução ligada](historical-final-on.json)
