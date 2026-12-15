# 15.8 • Água como serviço básico

Candidata isolada sobre a 15.6 corrigida (`d954169`), sem integrar outras candidatas.
O piloto liga duas instalações reais à mesma fonte: a exploração florestal
(`industry:forestry`) e a oficina de materiais (`industry:materials`). A quinta e o
moinho não têm essa dependência. Efeitos indiretos no comércio de bens continuam
possíveis; não há um bloqueio geral da economia.

## Contrato

- Novo cenário industrial: `Simulation.create({ workload: 'phase13', water: true, … })`.
  O padrão não ativa o serviço. A recarga segue o estado gravado, sem dotação
  adicional e sem migrar retroativamente lotes antigos.
- A dotação única da fonte é de 4.096 unidades inteiras. Há 8 alocadas a cada
  cliente e 4.080 na reserva comum. Uma entrega transfere unidades da reserva
  para um saldo alocado **na fonte**; não representa água já guardada no edifício.
  Reserva zero impede novas entregas; os saldos alocados podem ser usados até
  se esgotarem. Um corte bloqueia o acesso a ambos, sem perder ou repor saldos.
- A produção real consome **uma unidade por lote concluído** em instalação ligada.
  O limite entra na preparação do intervalo, antes da liquidação. Cada corte,
  restabelecimento ou entrega liquida primeiro o trabalho anterior à mudança e
  só depois recalcula a capacidade. O tempo sem serviço não produz lotes retroativos.
- `sim.industry!.command({ type: 'industry.water-refill', facilityId, units, sequence })`
  e `sim.industry!.command({ type: 'industry.water-switch', online, sequence })` passam
  pelo resolvedor atómico. O emissor reserva a próxima sequência uma vez
  (`water.sequence + 1`) e conserva-a ao reenviar o pedido. A sequência é comum
  à fonte; pedidos repetidos, saltos, entregas sem saldo ou durante um corte
  são rejeitados sem efeito. O teste de concorrência verifica a prioridade e
  o desempate estável por identificador do resolvedor.
- Invariante no estado e no carregamento: reserva + saldos alocados + total de
  lotes concluídos pelos dois clientes = 4.096. O consumo deriva dos contadores
  canónicos de produção. Não há segundo contador mutável, temporizador ou RNG.
- As ordens de reposição e corte são **explícitas**. Não há distribuição
  autónoma, recuperação natural da fonte, rede hidráulica, sede individual,
  efeito sanitário nem interface gráfica.

## Reprodução

Na raiz do repositório, com as dependências do lockfile:

```sh
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run tests/phase158-water.test.ts tests/phase156-machine.test.ts tests/industry06.test.ts tests/industry-invalidation06.test.ts tests/mobility06.test.ts packages/core/src/persistence.test.ts tests/phase15-joined.test.ts --maxWorkers=3 --minWorkers=1
node --max-old-space-size=3950 --import tsx tools/audit/phase158-water.ts > continuous.json
node --max-old-space-size=3950 --import tsx tools/audit/phase158-water.ts --reload > resumed.json
node --input-type=module -e "import fs from 'node:fs'; import assert from 'node:assert/strict'; const read = f => JSON.parse(fs.readFileSync(f, 'utf8')); const a = read('continuous.json'), b = read('resumed.json'); assert.equal(b.reloadHour,48); assert.deepEqual(a,{...b,reloadHour:null}); console.log(a.final)"
```

O cenário headless avança 60 minutos por passo, sem interrupção. Usa os
trabalhadores, horários, transporte e stocks da simulação. Não força produção.
O ensaio compara duas execuções independentes de 3.000 habitantes por sete dias.
À hora 8 transfere as 4.080 unidades restantes, metade para cada cliente; à
hora 24 corta; à hora 48 recarrega apenas no segundo braço, ainda durante
a interrupção, e depois reabre. Verifica a conservação a cada hora, rejeita
uma retirada acima da reserva e reenvia ordens antigas. Compara os SHA-256
dos saves completos dos sete dias, não apenas os saldos de água.

## Evidência

TypeScript passou; 53/53 testes dirigidos em sete ficheiros, incluindo os
dez casos novos. Não foi executada a suíte total. Em cópias independentes de
`d954169` e `64fdaf0`, o controlo sem água usou semente
`phase158-opt-out-control-v1`, 60 habitantes, 600 minutos em um único avanço
não interrompível. Nas três cargas (phase04, phase06, phase13), o SHA-256
do save completo coincidiu com a base e a recarga preservou o conteúdo byte a
byte. Resultados e métricas do ensaio em `evidence.json`.

À hora 8, ambos os clientes tinham esgotado as oito unidades iniciais.
No corte, a produção ficou em 152 e 10 lotes, respetivamente, durante 24 horas;
a quinta passou de 2.257 para 4.514. Após o restabelecimento, os dois
clientes voltaram a produzir e acabaram por consumir exatamente 2.048
unidades cada. A reserva e os dois saldos terminaram a zero. Os sete hashes
diários coincidiram, sem erro registado no EventBus em nenhum dos braços.
