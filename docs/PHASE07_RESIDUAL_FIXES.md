# Correções adicionais verificadas na Fase 07

O candidato `788eb2b` completou a reprodução económica corrigida de 15 dias e os benchmarks CTS. Os ensaios revelaram dois defeitos adicionais; os relatórios desse candidato permanecem intactos e não são apresentados como medições das regras posteriores.

## Necessidades dentro do abrigo

Uma intervenção controlada usou o mesmo adulto em casa, com três pães próprios existentes, fome 95 e a mesma seed. Só a condição meteorológica mudou entre claro e tempestade. Em 120 minutos, os quatro controlos — individual manual, individual procedural, coletivo completo e coletivo simples — comiam no tempo claro, mas consumiam zero pães na tempestade e chegavam a fome 100. Um segundo controlo com energia 10 confirmou também o bloqueio de descanso. Isto demonstra o defeito local; não identifica sozinho a causa de cada snapshot da cidade inteira.

A correção reconhece abrigo no domicílio à distância lógica já usada pelas ações (até quatro metros), sem viagem em curso, inundação ≥0,6 ou fogo ≥0,25. É uma aproximação lógica; não cria interiores ou física de edifícios. Aplica-se à camada de mobilidade do workload `phase06`; workloads anteriores conservam as suas regras.

No abrigo seguro, os cérebros podem dormir ou comer alimento próprio, através das ações temporais e do resolvedor existentes. Não passam a trabalhar ou procurar contactos no exterior durante a tempestade. Sem alimento próprio, continuam sem conseguir comer; não há compra remota provocada pela ação abrigada. Uma refeição em curso dentro de casa não é interrompida repetidamente como se o cidadão permanecesse exposto. A escolha da ação seguinte desconta também o item que está a ser consumido na mesma transação, evitando planear outra refeição a partir do último pão.

O contexto deriva apenas de localização, segurança física local e inventário privado. Não consulta stock comercial distante nem comunica informação à cidade. O CTS utiliza os mesmos campos e inclui-os na prova exata; as intenções preparadas passam à identidade `brain-intention:v2`, incompatível com entradas antigas. Save, journal e RNG mantêm os formatos anteriores.

## Uma fila grande não é um loop

O stress de 10.000 habitantes no candidato `788eb2b` confirmou 21 horas, atingiu o orçamento de parede e foi retomado. Na retoma ocorreu uma exceção real da engine: `SchedulerLoopError: More than 10000 tasks at logical minute 1860`. Não foi OOM nem timeout nessa segunda tentativa. O checkpoint anterior permaneceu recuperável.

O limite fixo de 10.000 tarefas por instante também recusava um controlo com 12.000 tarefas distintas, finitas. `Simulation.advance` passa a calcular um teto operacional a partir da fila pendente: no mínimo 10.000, até duas vezes a fila, com teto de um milhão. O limite global de trabalho permanece. Um chamador pode fornecer `maxSameTimeTasks` explicitamente para impor outro limite estrito. A biblioteca `WorldScheduler` conserva os seus limites configuráveis e os testes anteriores.

O controlo finito agora termina; um verdadeiro callback que se reagenda eternamente no mesmo minuto continua a falhar de forma limitada, incluindo quando há milhares de tarefas futuras. Tarefas ainda não executadas permanecem recuperáveis após um limite explícito. Não se aumentam intervalos de decisão nem se omite trabalho da cidade.

## Evidências e continuação

O conjunto direcionado final passou **79 testes em cinco ficheiros**, com typecheck aprovado. Os cenários e falhas anteriores estão em `artifacts/phases/phase-07/followup`, `food/hazard-*.json` e `integrity/finite-burst-before-fix*`. As verificações globais e os ensaios da revisão corrigida são registados separadamente.

O benchmark CTS também distingue agora `internalWarmup` (aquecimento real dentro de cada processo) do campo booleano `warmup` das repetições de aquecimento. A versão de relatório passa a `phase07-cts-v3`. Os ficheiros brutos v2 conservam as medições originais; não são reescritos nem misturados nas medianas v3.
