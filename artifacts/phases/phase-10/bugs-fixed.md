# Correções e verificações de regressão

| Risco reproduzido ou verificável | Regra aplicada | Evidência |
| --- | --- | --- |
| Uma refeição reativa podia tentar pagar quando o comércio já tinha fechado | A Fase 10 conclui rotinas alimentares com alimento próprio. A venda é uma transação distinta | [Teste causal ao fim da tarde](../../../tests/phase10-integration.test.ts) |
| Mudar de domicílio ou partilhá-lo podia tornar ambígua a origem ou propriedade de uma porção | A despensa tem compartimento por proprietário e habitação. A operação exige acesso à residência atual e valida stock no resolvedor | [Capacidade, concorrência, residência e morte](../../../tests/phase10-pantry.test.ts) |
| A regra de trabalho podia fazer abandonar a compra ao chegar ao balcão após o início do turno | Uma chegada de compra acabada de confirmar pode concluir a visita atual. Só os casos que respeitam as regras locais e a previsão efetuam a venda | [Chegada no limite do turno](../../../tests/phase10-provisioning.test.ts) |
| O ARP podia reiniciar uma refeição que terminava no mesmo minuto, deixando a comida intacta e a fome sem atualização | Na Fase 10, a rotina tem oportunidade de concluir o efeito antes de o ARP a substituir. O replaneamento espera pelo minuto seguinte | [Reprodução](recovery-boundary-before.log) · [Verificação após a correção](recovery-boundary-after.log) |
| Um processo que já terminou podia deixar um lock que continuava a responder à verificação de PID | Em Linux, o runner admite a retoma após verificar a identidade do proprietário em estado terminal | [Teste do processo em estado Z](zombie-lock-verification.json) |

O primeiro ensaio de 100 habitantes da Fase 10 parou após uma edição concorrente. O controlador guardou o checkpoint inicial e reportou `Runtime source changed during this attempt`. A repetição usou a fonte congelada e completou os três dias. [Tentativa preservada](phase10-100-check.stdout.log) · [Execução estável](stable-phase10-100.stdout.log)

O ensaio anterior à correção foi interrompido pelo supervisor após 6 dias e 11 horas confirmadas. A causa da interrupção foi a sinalização explícita após o teste negativo. A execução corrigida recomeça com a mesma seed e o mesmo estado económico. [Sinal observado](pre-fix-stop.json) · [Medições anteriores à correção](pre-fix-comparison/endurance.json)
