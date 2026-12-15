# 15.6 — Desgaste da primeira máquina de extração florestal

Base isolada: 6d5e9da (15.1–15.3 combinadas). Não depende de 15.4/15.5.
A funcionalidade é opcional: `Simulation.create({workload: 'phase13', machineWear: true})`
ou `Simulation.fromSave(snapshot, {machineWear: true})`. Requer indústria (fase 06 ou posterior).
Saves sem o piloto permanecem inalterados por padrão. Se o piloto já existia sem
`preparedSlots`, a recarga inicializa a contagem com o equipamento presente no save, antes
de qualquer transferência. Não há UI, desgaste de edifícios nem seleção automática de reparadores.

## Contrato

- A primeira máquina instalada em `industry:forestry` suporta 12 lotes próprios. Os lotes concluídos
  são distribuídos ciclicamente entre as máquinas instaladas. A avaria retira uma unidade de
  capacidade, não a mercadoria física. Sem outra máquina, a receita para sem consumir madeira.
  A condição pertence à posição zero da instalação, não a um objeto transportável.
  Ao mudar o stock, os lotes já acumulados usam a distribuição de posições preparada no
  início do intervalo. Os lotes seguintes usam a nova distribuição; o crédito fracionário
  continua na instalação e só há desgaste quando o lote é concluído.
- Para iniciar, usar `sim.industry!.command({type: 'industry.repair-start', facilityId: 'industry:forestry', attempt})`.
  Para cada nova ordem, definir `attempt = machineWear.attempts + 1` uma única vez. Reenvios
  mantêm o número original, mesmo após cancelamento, falta de material no fim ou recarga.
  Uma ordem já aceite não volta a abrir; números omitidos, anteriores ou saltados são recusados.
  É preciso ter uma unidade de `building-material` no estabelecimento. Não se cria stock nem se
  reserva o material. Após 60 minutos lógicos o resolver volta a verificar a disponibilidade
  e consome uma unidade na mesma transação que restitui a capacidade. Se o material tiver
  saído, a tentativa termina sem consumo, a máquina continua avariada e é preciso nova ordem.
- Para cancelar antes do prazo, enviar `industry.repair-cancel` com o mesmo `facilityId` e
  `attempt` igual ao contador `machineWear.attempts` da ordem iniciada. Tentativas obsoletas
  são recusadas. O scheduler conclui a tentativa pendente também após recarga.

## Verificação

- `npm run typecheck`
- `node_modules/.bin/vitest run tests/phase15*.test.ts tests/industry*.test.ts --maxWorkers=3`:
  90 passaram, incluindo os 14 do piloto. Os testes cobrem a troca de 2→1 e 1→2 máquinas no
  minuto 496 (4 e 2 lotes respetivamente, ambos com 2 pontos de desgaste), trocas adjacentes
  com crédito fracionário, recarga de um save anterior e reenvio após cancelamento ou falta
  de material. Dois testes preexistentes de escala desativados por padrão.
- `node --import tsx tools/audit/phase156-machine.ts`: 300 habitantes × 15 dias (fase 13).
  O cenário transfere a máquina sobressalente para o inventário mundial e leva um material
  mundial para a exploração. Não cria bens. O ramo retomado nasce a meio da reparação; os dois
  estados completos são comparados ao concluir e diariamente. Os minutos em evidence.json
  são instantes do relógio mundial; a primeira avaria é observada por amostragem de 30 minutos.
  Após o segundo ciclo não há outra ordem de reparação: a produção florestal permanece parada
  e os restantes setores continuam. O teste com duas máquinas verifica o caso sem isolamento.
