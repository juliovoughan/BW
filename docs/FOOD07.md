# Fase 07-A: diagnóstico e resposta alimentar

## Estado e evidências

**IMPLEMENTADO E TESTADO:** observador headless da cadeia alimentar; reposição paga do exterior quando a produção local não satisfaz o objetivo de stock; deduplicação entre carga local e exterior; aquisição de materiais antes de iniciar uma expansão; observação individual de uma compra presencial sem stock. A recuperação completa da cidade histórica continua **PARCIAL**, sujeita aos ensaios prolongados. As alterações não garantem prosperidade ou sobrevivência.

O ponto de partida económico foi o checkpoint confirmado da Fase 06: seed `phase06-endurance-v1`, workload `phase06`, população inicial 3.000, instante lógico 22.020, após 15 dias. A leitura conservou o SHA-256 portátil completo `3675a9e128b01f4c4272470ea997a97a760d21e2833afdc830e6c188a63aad95`. Existiam 2.856 residentes e 2.670 com fome armazenada ≥90. A projeção diagnóstica dos minutos ainda não materializados indicava 2.674; os dois indicadores são distintos.

Este checkpoint é uma evidência histórica validada por leitura. Não equivale a uma nova execução integral de 15 dias. A primeira tentativa nova foi interrompida antes da conclusão; o runner retomável e os ensaios congelados da Fase 07 registam os estados efetivamente concluídos separadamente.

Os dados novos ficam em `artifacts/phases/phase-07/food/`. Os relatórios históricos da Fase 06 permanecem intactos. O primeiro ficheiro `historical-food-diagnostics.json` utilizava um critério demasiado amplo de alimento, incluindo água com nutrição 2; os resultados relativos a cidadãos com comida desse ficheiro não devem ser usados. Os ensaios `*-v2.json` usam apenas bens com nutrição ≥10 e conservam a evidência anterior sem a substituir.

## Gargalos demonstrados

1. **Capacidade insuficiente e expansão circular.** As cinco padarias tinham um forno instalado cada: capacidade nominal conjunta de 1.920 pães por turno contratual de oito horas, antes de descontar ausências, falta de inputs e interrupções. A estimativa empresarial de procura desejada somava 8.495,88 pães/dia; é uma previsão de necessidades e recuperação, não consumo observado. Cada padaria possuía um forno suplente e entre 9,4 e 11,3 milhões de cêntimos, mas não materiais entregues. O produtor local tinha 4.221 unidades de materiais. O investimento exigia materiais antes de criar o projeto, enquanto o abastecimento só os procurava depois de o projeto estar `building`.
2. **Reposição exterior indevidamente desativada.** A simples presença de `world.industry` impedia encomendas automáticas de farinha e pão, mesmo sem capacidade instalada suficiente. Havia 270.000 unidades finitas de farinha no fornecedor exterior e capital nas empresas; essa reserva não foi utilizada no controlo congelado.
3. **Produção primária e transformação limitadas por trabalho real.** Em 15 dias a exploração agrícola produziu 13.986 unidades de trigo e o moinho 13.009 de farinha. Os contratos e as máquinas não constituem presença física: os diagnósticos registam trabalhadores produtivos separadamente. A cadeia pode continuar limitada por mão de obra, horários, deslocações, fome e clima depois das correções. Não foi atribuída causalidade exclusiva a uma dessas condições nem foram criados trabalhadores adicionais.
4. **As refeições não estavam globalmente presas nos inventários.** No controlo de mais um dia, apenas 0–6 residentes famintos tinham alimento individual nas observações de duas em duas horas, num universo de aproximadamente 2.850. Houve 1.318 consumos e muitas tentativas de refeição sem alimento. Isto afasta a hipótese de comida acumulada nas pessoas como explicação principal deste cenário; não prova ausência de todos os bugs de consumo possíveis.

## Intervenções controladas anteriores às correções

Os quatro ensaios abaixo começaram com o mesmo SHA-256 completo e usaram o runtime congelado `4a80606`. As intervenções chamaram somente as APIs existentes de compra, transporte e abastecimento, com pagamento, stock finito e tempo de entrega. A carga concorrente do servidor impede comparar as suas durações como benchmark de desempenho.

| Intervenção | Duração adicional | Refeições executadas | Projetos iniciados | Fome ≥90 no final |
|---|---:|---:|---:|---:|
| Nenhuma | 1 dia | 1.318 | 0 | 2.661 / 2.840 residentes |
| Comprar materiais locais | 1 dia | 1.318 | 0 | 2.661 / 2.840 |
| Comprar materiais locais | 2 dias | 2.636 | 5 | 2.686 / 2.824 |
| Importar farinha paga | 1 dia | 1.584 | 0 | 2.673 / 2.840 |

Os materiais chegaram depois da primeira revisão empresarial. A revisão seguinte, no minuto 23.461, ocorreu um minuto depois do fim do ensaio de um dia. No ensaio de dois dias os cinco projetos começaram autonomamente após essa revisão. Isto demonstra o bloqueio de aquisição, sem alegar que obras produzem alimento antes de concluídas.

A farinha paga aumentou os consumos em 266 unidades, aproximadamente 20,2%, mas **não recuperou a fome ao amanhecer**. O indicador final piorou ligeiramente. Aumento de consumo não é prova suficiente de recuperação: continuavam a faltar fornos, trabalho e tempo de expansão.

## Correções integradas

`IndustryEngine.supplyFoodBusinesses` procura materiais antes de uma expansão quando há procura acima da capacidade e um forno real, disponível ou em trânsito. O projeto reserva os materiais entregues através do resolvedor existente. Não são encomendados materiais adicionais apenas porque a construção já começou.

`TransportEngine.reorderEconomic` permite novamente compras pagas de farinha, pão e materiais com indústria instalada. O objetivo desconta o stock, a carga local em trânsito e as encomendas exteriores, reduzindo duplicações. O mesmo cálculo `incomingIndustryGoods` é utilizado pela aquisição local e pela previsão de procura industrial: uma encomenda exterior já paga também preenche o objetivo local, sem gerar outra carga ou procura fictícia. Mantêm-se preços, viabilidade, fundos, reservas exteriores finitas, capacidade de rota, atrasos e pagamentos à contraparte exterior. A indústria local recebe encomendas pelas regras existentes; não recebe proteção que garanta vendas ou solvência.

Uma tentativa de compra sem stock pode criar uma observação social apenas para quem se encontra fisicamente próximo do estabelecimento aberto. Uma consulta remota não atualiza o conhecimento; o esgotamento de stock não altera automaticamente crenças ou objetivos distantes. As transações continuam a verificar os recursos reais no instante da execução.

Não há reposição gratuita, redução de fome sem consumo, perdão de dívidas, criação de dinheiro, máquinas ou alimentos, chegada instantânea de carga ou obrigação de manter todos os habitantes na cidade.

## Validação executada

`tests/food07.test.ts` contém dez testes: recuperação financiada com farinha exterior; esgotamento real de recursos; bloqueio logístico; consumidor sem dinheiro perante stock existente; adultos atribuídos a trabalho não alimentar; compra seguida de refeição temporal sem consumo antecipado; materiais locais entregues antes de existir um projeto; deduplicação da reposição exterior perante carga local paga; deduplicação local e previsão industrial perante carga exterior; e medição de latência zero quando a aquisição e o consumo acontecem na mesma transação confirmada.

A simulação e o observador produzem estados finais idênticos no teste da refeição. São usados o scheduler, resolvedor, economia e transporte reais. As condições iniciais controladas dos testes são explicitamente diferentes da cidade histórica e não são regras de reabastecimento do runtime.

Execução de regressão efetuada:

```sh
npx vitest run tests/food07.test.ts tests/industry06.test.ts tests/economy05.test.ts packages/simulation/src/population/population-economy.test.ts --reporter=json --outputFile=artifacts/phases/phase-07/food/scenarios-regression-v4.json
```

Resultado: **28 testes aprovados, zero falhas**. As tentativas anteriores, incluindo três falhas esperadas antes das correções e um erro corrigido no cenário de teste que sobrescrevia uma viagem em curso, permanecem nos relatórios. O typecheck também foi executado e aprovado antes desta regressão. A validação global da fase é reportada pelo coordenador.

Após a proteção final contra a duplicação no sentido exterior→local e a medição de aquisição atómica, o typecheck e os **15 testes de alimentação e indústria** passaram em `final-food-guards-v6.json`. O observador identifica a compra pelo pagamento canónico, mesmo quando a compra e o consumo deixam o inventário individual com a mesma quantidade inicial. Isto corrige a instrumentação; não aplica qualquer consequência adicional.

## Ferramentas e limites

```sh
# Diagnóstico novo, seed e workload explícitos.
node --import tsx tools/diagnostics/food07.ts --population 3000 --days 15 --seed phase06-endurance-v1 --workload phase06 --sample-minutes 60 --output artifacts/runs/phase-07/food-diagnostic.json

# Diagnóstico de um checkpoint existente, com o mesmo limite de segmento do writer.
node --import tsx tools/diagnostics/food07.ts --checkpoint-store /caminho/checkpoints --slot endurance --segment-bytes 524288 --minutes 1440 --sample-minutes 120 --output artifacts/runs/phase-07/food-after-checkpoint.json

# Intervenção manual de diagnóstico: não é a política económica automática.
node --import tsx tools/diagnostics/food07-interventions.ts --checkpoint-store /caminho/checkpoints --experiment materials --minutes 2880 --sample-minutes 120 --output artifacts/runs/phase-07/materials-control.json
```

O observador não altera RNG, tempo lógico, estado ou scheduler. Retém um pequeno registo por cidadão e métricas agregadas; não copia mundos para prever o futuro. Os tempos e intervalos do ensaio são declarados no relatório. O diagnóstico passa a registar hashes portáteis iniciais e finais e verifica alterações do código no disco; uma fonte alterada deixa o ensaio `INCOMPLETE`, sem ser classificada como falha da engine.

O ensaio exploratório `recovery-from-historical-5d.json` iniciou antes dessa última instrumentação do controlador e antes da proteção final de encomendas no sentido exterior→local. Concluiu cinco dias adicionais: 14.434 refeições, 6.021 unidades de farinha exterior pagas, dez expansões concluídas, fornos de 5 para 15 e trabalhadores alimentares de 10 para 24. Os residentes passaram de 2.856 para 2.776. A fome armazenada ≥90 passou de 2.670 para 1.504 e a projeção de 2.674 para 1.533; continua uma crise grave, pelo que o resultado é **recuperação parcial**.

Esse ensaio deve ser acompanhado de `recovery-from-historical-5d.context.json` e não tratado como certificação da revisão final de código. A nova execução congelada do cenário original, os resultados de resistência e a confirmação de recuperação completa são apresentados separadamente quando terminarem.

Continuam a existir simplificações: retalho NPC no mesmo território usa o acesso regional preexistente; produção agrícola não modela parcelas sazonais completas; capacidade adicional demora revisões, compra, entrega e instalação; não foi implementado um equilíbrio económico garantido. O CTS não transforma consultas à verdade objetiva em conhecimento individual.
