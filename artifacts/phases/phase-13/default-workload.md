# Modo padrão e compatibilidade

`Simulation.create()` continua a criar o workload `phase04`, agora nomeado em `DEFAULT_SIMULATION_WORKLOAD`. `phase12` permanece acessível como controlo e `phase13` é selecionado explicitamente. A sequência atual prioriza a verificação determinística e a avaliação alimentar antes de qualquer mudança de padrão. O ensaio de três dias termina antes do quarto dia, quando ocorreu o pico alimentar histórico. [Runtime](../../../packages/simulation/src/runtime.ts) · [Contexto alimentar](../phase-12/early-hunger.md)

O modo do mundo carregado é preservado. Uma migração solicitada para `phase13` é feita sobre a cópia carregada e mantém ações físicas, emprego e memória de recuperação. Os saves antigos continuam legíveis no próprio modo. A remoção de modos antigos deve acontecer após validar o percurso padrão, liberar uma migração de convivência e encerrar as comparações que ainda dependem deles. [Fronteira e migração](canonical-derived-map.md)
