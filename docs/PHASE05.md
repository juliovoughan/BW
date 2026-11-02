# Economia, demografia e persistência escalável

Os novos módulos pertencem ao workload explícito `phase05`. O workload padrão e o protótipo gráfico continuam em `phase04`; carregar um save não muda as suas regras. `Simulation.fromSave(save,{workload:'phase05'})` atualiza uma cópia validada. Pedir um workload anterior ao do save é rejeitado. O envelope JSON mantém versão 1; `economics` e `demography` são extensões opcionais em versão 1.

```ts
const city = createSimulation({seed:'harbor-economy',population:300,workload:'phase05'});
city.advance(1440,{interruptible:false});
console.log(city.world.economics?.stats, city.urban?.city());
```

## Produção e empresas

O `EconomyEngine` existente instala os novos handlers quando a extensão económica está presente. `EconomicDraft` aplica produção, compras, consumo, salários, decisões e projetos na mesma transação do núcleo. Inventários, contas e contratos mantêm uma única fonte de verdade.

A produção acumula milésimos inteiros de lote a partir de uma taxa preparada: fornos, trabalhadores efetivamente no estabelecimento, qualificações, horário, insumos e espaço. O cursor e a validade impedem fabricar retroativamente com farinha que chegou depois do intervalo. Trabalho sem insumo/espaço não vira um crédito ilimitado para o futuro. Mudar a frequência das atualizações não concede lotes gratuitos.

O modelo alimentar distingue necessidade atual, procura desejada, procura financiável, vendas, stock, capacidade e produção. O preço usa custos, escassez e uma aproximação da concorrência, aproximando-se do alvo gradualmente. A procura regional é dividida pelo número de empresas locais; ainda não existe um modelo completo de concorrência por preços nem elasticidade configurável por categoria. Pão e bolachas usam farinha real. Compras verificam o bem, preço, stock e capacidade de pagamento; a seleção de refeições e o consumo verificam as propriedades nutricionais. A preferência alimentar individual e a otimização completa dos preços relativos entre alimentos permanecem parciais. Os valores são simplificações configuráveis, não uma validação científica de nutrição ou macroeconomia.

Empresas podem reduzir excesso de pessoal, contratar se o trabalho for o gargalo e houver reserva salarial, comprar equipamento por frete, pagar instalação e concluir o projeto num prazo persistente. Uma abertura exige investidor adulto, capital próprio e instalações existentes desocupadas, sem proprietário atribuído e com caixa e stocks vazios. Equipamentos só ficam produtivos depois da entrega e da instalação; o modelo completo de compra ou arrendamento imobiliário permanece pendente. Encerramento conserva contas, mercadorias, equipamentos e dívidas. Salários realmente trabalhados são liquidados uma vez ou registrados como obrigação, inclusive ao despedir, emigrar ou morrer.

Em escassez, um empregado com fome pode selecionar um turno curto no seu produtor alimentar conhecido, respeitando deslocação, horário, descanso e riscos. A empresa pode fornecer uma refeição em espécie a quem efetivamente produziu, retirando-a do produto real. O benefício transfere stock: o cidadão ainda precisa executar uma ação de comer. Nos cenários verificados, esse mecanismo permitiu retomar a produção quando os trabalhadores tentavam obter pão inexistente. A resposta depende de trabalho elegível, energia, segurança e insumos disponíveis; não garante recuperação em qualquer crise.

O recorte operacional é alimentar: empregadores de outros setores mantêm o comportamento anterior. Crédito bancário, liquidação geral de ativos, instalações novas, turnos múltiplos e uma economia multissetorial completa estão pendentes. A previsão de capacidade assume os horários demonstrativos; não deve ser confundida com a produção efetiva observada. Os relatos financeiros resumidos usam custos estimados para decisões; a conservação monetária verifica o livro de transferências real.

## Demografia e contexto

`DemographyEngine` agenda avaliações e viagens. A decisão considera dificuldade alimentar e financeira, trabalho, segurança, saúde, vínculos e possibilidade de pagar a mudança. Fome temporária antes da refeição não recebe o mesmo peso que falta de acesso aos alimentos. Adultos sem recursos podem ficar presos na crise.

Uma viagem liberta o emprego e a habitação, paga a contraparte exterior, conserva obrigações e agenda a chegada. Grupos precisam partilhar um agregado e cada adulto precisa consentir; colegas de casa não são convertidos em parentes. Regresso reserva espaço real, incluindo a ocupação do jogador, e retoma coortes/índices sem recriar o cidadão. Mortos não regressam à atividade.

`isUrbanResident(world,id)` distingue residentes de viajantes/emigrantes sem alterar a vida biológica ou o cérebro persistente. As guardas também existem no resolvedor para impedir emprego, ações, rotinas e observação presencial inválidos. Relações, património, conhecimentos e dívidas continuam consultáveis fora da cidade. A primeira versão mantém o registo completo do emigrante, sem alegar compactação individual. O complemento implementa admissão de novas identidades adultas financiadas, com reserva de vaga/alojamento e chegada persistente. O regresso de identidades existentes também funciona; ver PHASE05_COMPLETION.md.

`UrbanContextIndex` é uma projeção numérica incremental e reconstruível de região/cidade/agregado. Não duplica dinheiro, bens ou biografias. Empresas e o exterior fornecem outros níveis de contexto. A hierarquia completa de bairros e organizações permanece parcial.

A avaliação demográfica inicial usa o pão como indicador alimentar local. O consumo já aceita o alimento alternativo, mas esse indicador de atração/pressão ainda não agrega integralmente todos os substitutos nutricionais. Expandir o catálogo exige rever também esse indicador; não se apresenta a heurística como um modelo geral de segurança alimentar.

## Persistência e memória

O snapshot público continua destacado. Eliminaram-se validações repetidas apenas quando a migração é um no-op comprovado; entradas inválidas e resultados de migrações continuam validados. A compactação mede bytes UTF-8 sem strings/buffers mundiais e conserva todos os recibos. O frete expandido usa cópias por registo; o histórico não é apagado para reduzir RAM.

```ts
const store = new CheckpointStore(adapter); // Node, IndexedDB ou memória
await city.checkpoint(store,'main');
city.dispose();
const loaded = await Simulation.fromCheckpoint(store,'main');
```

Durante `checkpoint`, a simulação pausa comandos. Os adaptadores escrevem páginas limitadas e imutáveis com hashes, depois ativam um manifesto por compare-and-swap. Uma escrita interrompida conserva uma época consistente recuperável. O loader segmentado entrega ownership privado dos registos ao runtime, evitando outro clone mundial. A escrita JSON em fluxo também existe; ler esse JSON ainda exige parse completo.

Reutilização de páginas é persistência incremental de conteúdo. O complemento acrescenta um journal de deltas de estado confirmado, com sequência, hashchain e deduplicação por lote. O complemento permite retirar o histórico financeiro da RAM e consultá-lo por páginas; dados sociais e operacionais permanecem ativos. Não se adotaram SoA/Float32, interning, pools ou workers gerais sem demonstração de vantagem. Não houve aumento do heap Node nem descarte de dados persistentes para passar os ensaios.

Ver [PERSISTENCE05.md](PERSISTENCE05.md), [MEMORY05.md](MEMORY05.md), [LOGISTICS05.md](LOGISTICS05.md), [SCENARIOS05.md](SCENARIOS05.md) e [resultados medidos](../BENCHMARKS.md). Perfis, tentativas, comandos e limitações ficam no [arquivo da fase](../artifacts/phases/phase-05).
