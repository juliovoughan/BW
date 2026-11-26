# Roadmap e estado real

## Fase 12

- Implementado no workload opt-in `phase12`: fila persistente até oito intenções, prioridade, suspensão, conhecimento localizado, compra unificada de NPC, trabalho, alimentação e interações representativas.
- Parcial: cobertura de ações institucionais e dos encontros sociais autónomos, dependências de reabertura de rotas, preparação de sequências e representação por distância.
- Próxima decisão: avaliar a trajetória alimentar e o custo das coortes durante a resistência antes de fazer qualquer adoção por padrão. [Estado e evidências](artifacts/phases/phase-12/phase-summary.md) · [Trabalho priorizado](artifacts/phases/phase-12/recommendations-phase13.md)

## Implementado nesta versão

- Fundação determinística, comandos atómicos, integridade, event bus e persistência versionada.
- Scheduler adaptativo com fila temporal, prioridades, dependências, wake, métricas e guardas.
- População adulta coerente, NPC manual, três cérebros, coortes, histerese, rotina e continuidade.
- Ambiente regional persistente, calendário, estações e clima; solo/vegetação/fauna/inundação e evolução de fogo existente simplificados.
- Protótipo gráfico isométrico, controlo desktop/toque, inspeção e save/load local.
- Eventos JSON com consequências e textos externos localizados; validação de cobertura.
- Ferramentas headless, benchmarks de escala e testes do núcleo/integrados/browser.
- Economia local com stocks finitos, receitas, abastecimento pago, compras e alimentação dos cidadãos.
- Candidaturas, contratos, demissão, salários de turnos e despesas/dívida.
- Objetos utilizáveis com reserva, duração, efeitos, interrupção e save em curso.
- Aparência adulta, quatro cenários, um traço extra na criação e aquisição posterior com proveniência.
- Dois desafios económicos com personagens fixos e objetivos persistentes.
- Personalidade com intensidade, aquisição por dias distintos, reforço e perda por contradições voluntárias persistentes.
- Reputação coletiva isolada por comunidade, prova institucional/testemunhas, perda por abandono voluntário e recuperação por novos dias de apoio, sem perda passiva.
- Competências de serviço, comunicação e estudo: prática, níveis, perda de XP por desuso e retenção permanente da aprendizagem.
- Evidências transacionais persistentes, deduplicação, processamento em lotes e agendamento adaptativo do desuso.
- Mesmos componentes e seletores para jogador/NPCs; efeitos nas decisões, função profissional com nível mínimo e migração de saves anteriores.
- TXT consolidado por fase com changelog, relatórios disponíveis, metadados e hashes dos arquivos originais.
- Profiling populacional por operação/cérebro/cidadão, leituras internas sem cópias desnecessárias e invalidação seletiva no workload expandido.
- Grafo direcional, encontros autónomos por localização, factos, informação recebida, crenças e rumores limitados com proveniência.
- Objetivos persistentes e modelos curtos para carreira, aprendizagem de serviço, contacto e abastecimento; prática/contratação reais.
- Compactação exata e opcional de recibos, preservando deduplicação e consequências futuras.
- Inspector social só de leitura, paginação e pequeno grafo dos contactos apresentados.
- Veados/raposas contados, reprodução, mortalidade, migração e integração ambiental.
- Importação/exportação com contraparte finita, reservas, pagamentos, carga, tempo de viagem e atrasos persistentes.

- Workload económico explícito com produção por tempo, trabalho presente, qualificações, equipamento, insumos e armazenamento; refeições de pessoal transferem alimento efetivamente produzido.
- Preços amortecidos, procura física/efetiva, custos, expectativas, decisões de pessoal, projetos com pagamento e prazos, abertura em instalações existentes desocupadas, sem proprietário atribuído e com caixa/stocks vazios, e encerramento com dívidas conservadas.
- Migração adulta paga, viagens persistentes, libertação/reserva de habitação, suspensão da participação urbana e regresso sem recriar identidade.
- Projeções incrementais reconstruíveis de cidade, região e agregado familiar, sem dupla contagem de cidadãos.
- Escrita JSON por blocos, checkpoints segmentados com hashes, compare-and-swap e adaptadores Node/IndexedDB; reutilização de páginas e inspeção seletiva limitada.
- Profiling de heap/RSS/GC por operação e redução de validações/cópias redundantes, com comparação de estados completos.

## Parcial e limites

- Emprego: vagas de entrada e uma função qualificada por serviço nível 2, candidaturas, contratos e salários; sem progressão profissional completa, promoções ou escola técnica. O nível não provoca despedimento automático e o salário demonstrativo é igual nas duas funções.
- Economia: a carga legada mantém três bens/uma receita. A Fase 05 acrescenta um alimento alternativo, bens de capital, produção temporal, empresas e insolvência no setor alimentar. Outros empregadores de serviços ainda usam o modelo anterior; impostos, crédito bancário, liquidação geral de ativos, múltiplos setores, construção de novas instalações e compra/arrendamento imobiliário completo permanecem pendentes. A concorrência é aproximada pela divisão da procura entre empresas locais; não há elasticidades por categoria nem concorrência completa por preços. Preferências dietéticas e escolha ótima entre alimentos estão parciais. Turnos curtos de abastecimento próprio e refeições de pessoal permitiram retomar a produção nos cenários verificados, dependendo de trabalho, energia, segurança e insumos disponíveis. Recuperação e equilíbrio não são garantidos.
- Objetos: fixtures nas entradas dos edifícios para testar a engine; interiores e mobiliário editável não existem ainda. NPCs usam alimentação/economia autonomamente; uso geral de mobiliário é uma API, sem planeador autónomo completo.
- Desenvolvimento: oito personalidades, três competências, duas reputações e poucos produtores demonstrativos de evidência. Nem todos os traços do catálogo têm comportamentos autónomos de aquisição no cenário; oposição/substituição e catálogo completo de talentos ficam pendentes.
- Relações/conhecimento: grafo direcional, fontes, crenças e rumores; sem revisão geral de crenças, genealogias, namoro autónomo ou observação com oclusão. Capacidade de conhecimento é limitada e não é reciclada automaticamente.
- Cérebros: algoritmos partilhados e promoção por 60 minutos após iniciar conversa; análise cognitiva e variedade de objetivos ainda simplificadas.
- Navegação: colisão/rota do jogador e deslocações lógicas dos NPCs; sem tráfego, carros ou interiores navegáveis.
- Mundo: cinco chunks regionais e uma cena costeira; sem streaming de terreno detalhado nem mapa completo da cidade.
- Ambiente/fauna: duas espécies contadas com tiers por distância partilhando as equações ecológicas; sem cérebros animais completos, ignição ou propagação de fogo entre regiões.
- Saúde: valor básico e operação de morte/arquivo; sem doenças, tratamentos e mortalidade natural.
- Narrativa: exemplos e verificações estáticas; sem corpus grande e sem prova formal de alcançabilidade.
- Temas adultos: elegibilidade 18+, categorias, consentimento explícito e preferências pela API; sem menu/persistência de preferências e sem conteúdo demonstrativo explícito.
- Demografia: emigração e regresso de cidadãos existentes; admissão de novos adultos implementada no complemento. Natalidade, envelhecimento contínuo e arquivo exterior compacto ainda não implementados.
- Persistência: checkpoints reduzem cópias e escrita repetida, mas os dados sociais/operacionais continuam na RAM; o histórico financeiro pode ser descarregado. O complemento implementa journal de deltas confirmados e histórico financeiro frio. Paginação de outros dados operacionais e recolha segura de blobs antigos permanecem pendentes.
- Android: interface tátil e separação offline; sem pacote APK/Capacitor nem testes em hardware Android real.

## Ainda não iniciado

Veículos e transporte público; logística rodoviária geral; construção e mercado imobiliário; medicina/epidemiologia; crime, investigação e justiça; organizações com decisões próprias; magia, instituições ocultas e ilha amaldiçoada; envelhecimento e natalidade; arte definitiva; áudio; interiores e vários pisos. A migração de vida 1 → 2 está implementada; migrações de futuras versões dependem dos formatos que vierem a existir.

## Próximas prioridades

1. Perfilar no navegador e em Android real; separar lotes em worker se o custo medido justificar.
2. Reforçar rotas e reserva de espaço: entradas de edifícios, interiores, ocupação e horários de serviços.
3. Expandir a resposta económica já funcional para outros setores, qualificar previsões de procura e custos contra o livro financeiro real, verificar necessidade alimentar durante todo o dia e acrescentar crédito/liquidação com contrapartes reais. Não confundir fome antes da refeição com escassez persistente; medir ambas.
4. Acrescentar produtores reais de evidência para mais personalidades e reputações, formação e consequências profissionais; validar semanas e meses de autonomia.
5. Expandir a compactação para histórico financeiro e biografias preservando auditoria, proveniência e obrigações; os recibos já possuem codificação exata opcional. Reduzir também a latência de travessia/gravação segmentada e medir external/ArrayBuffers; reutilização de páginas ainda não elimina esse custo.
6. Criar editor de conteúdo/mapa e melhorar a cobertura narrativa com o autor.
7. Adicionar cache offline e empacotamento Capacitor, testando persistência em suspensões e atualizações.

## Riscos técnicos conhecidos

- Histórico de transações, memórias importantes e ocorrências cresce em sessões longas. A compactação dos recibos reduz a representação sem reduzir a quantidade de IDs; não existe descarte geral de histórico. Os recibos não podem ser apagados junto com o log sem um protocolo que impeça repetição de consequências.
- A API JSON compatível ainda faz snapshot/parse completos. Checkpoints segmentados evitam outra cópia mundial e a string integral, mas a validação e a reconstrução continuam a ter custo proporcional ao estado; páginas antigas ainda ocupam disco. Medir em dispositivos reais antes de prometer custos móveis.
- Decisões coletivas são simplificações. É necessário validar consistência de resultados entre níveis cognitivos conforme os comportamentos cresçam.
- Histerese evita oscilação por distância, mas mudanças externas frequentes podem aumentar despertares de coortes.
- O terreno lógico e visual precisam de convergir para um único formato de mapas antes de expandir interiores e obstáculos complexos.
- Float de necessidades/ecologia é reproduzível no runtime testado; determinismo bit a bit entre engines JavaScript diferentes não foi certificado.
- Benchmarks neste container não estabelecem desempenho móvel. Ver [BENCHMARKS.md](BENCHMARKS.md).
- O scheduler central continua síncrono; grandes avanços podem bloquear a UI até existir trabalho dividido ou execução em worker. Os máximos observados e custos dos dois workloads estão no relatório de benchmarks.

O complemento da Fase 05 também inclui reservas de vagas para adultos em trânsito, integração dinâmica das coortes populacionais/de competências/objetivos, recuperação de journal sem reexecutar eventos, exportação portátil hidratada e CLI com lotes duráveis. Resultados e limites: docs/PHASE05_COMPLETION.md.


## Estado da Fase 06

- **IMPLEMENTADO:** workload explícito e atualização destacada; receitas industriais configuradas/validadas; reservas finitas, contratação, trabalho válido, procura/preços e expedições B2B pagas; renda, dívida, propriedade, mudança residencial de NPCs, terrenos/projetos finitos, casa nova e expansão de instalações/armazenamento.
- **IMPLEMENTADO:** viagens pessoais temporais, frete local, capacidade, custos, bloqueios, atrasos e continuidade; orçamento de operações de memória, exportação portátil completa em fluxo, inspeção seletiva de checkpoints e arquivo seguro adicional de biografias concluídas.
- **PROTÓTIPO / INTEGRAÇÃO REJEITADA:** SoA Float64 e cópia seletiva conservadora, disponíveis em ferramentas/testes; medições não justificaram substituir o estado canónico atual.
- **PARCIAL:** habitação/construção é uma abstração por vagas, empreiteiro e materiais; expansão produtiva não cria máquinas, interiores ou física. Arrendamento comercial, manutenção, hipotecas e heranças não foram implementados. O contrato antigo de renda do jogador ainda limita a sua relocalização.
- **PENDENTE:** paging de cidadãos ativos e de todas as classes de histórico, GC seguro de blobs, custos móveis reais, workers, calibração económica de longo prazo e contratos urbanos mais ricos. As integrações e medições finais da fase ficam classificadas individualmente no relatório de evidências.
- **NÃO INICIADO nesta fase:** sistemas novos de medicina, educação, energia/rede de infraestruturas; veículos físicos/transporte público; interface de jogo nova. Os módulos ambientais, sociais e de formação simples anteriores continuam em uso.

Prioridade seguinte: usar os dados medidos de resistência para corrigir gargalos e crescimento do estado antes de ampliar setores, crédito ou serviços. Não tratar um edifício construído como prova de mercado urbano equilibrado.

Os ensaios finais também identificam custos lineares na cópia das tabelas alteradas de viagens/remessas e contratos. Agrupar cobranças/deslocações mantendo transações atómicas e referências antigas isoladas é um candidato a profiling futuro; não foi introduzida outra representação persistente para ocultar esse custo nesta fase.

Prioridade imediata após a Fase 06: investigar o défice alimentar observado em 2.670/2.856 residentes no snapshot do dia 15. Rever capacidade, procura financiável, contratação, deslocações/acesso, investimento em equipamento e coordenação da oferta local com compras exteriores finitas. A cidade não foi certificada como equilibrada.

## Estado da Fase 07

- **IMPLEMENTADO / TESTADO:** diagnóstico alimentar por estágios; compra finita e paga do exterior perante défice de inputs; materiais entregues antes de iniciar investimento; deduplicação de carga local/exterior; informação individual por compra presencial falhada. Recuperação global continua dependente de capacidade, trabalho, capital, logística e tempo; não existe equilíbrio garantido.
- **IMPLEMENTADO / TESTADO:** comer alimento próprio e descansar no domicílio seguro durante tempestade, nos três cérebros; continuidade equivalente com CTS e invalidação do alimento consumido. O abrigo é uma condição lógica de localização/perigo, sem interiores novos. O scheduler aceita rajadas grandes e finitas e continua a interromper loops reais.
- **IMPLEMENTADO / TESTADO:** profiler destacável por subsistema, amostragem CPU, métricas de memória/GC e ensaios retomáveis com checkpoints, manifesto atómico, hashes completos, supervisão e causas de interrupção conservadoras. Os ensaios de grande escala são classificados separadamente nas evidências.
- **PROTÓTIPO / TESTADO:** CTS opcional com prioridades, um a três horizontes, limites e cancelamento; preparação pura de calendários, contactos e intenções de rotina, seguida de revalidação e fallback. Não prepara planos completos do AutonomyEngine ou futuros económicos.
- **IMPLEMENTADO / TESTADO:** BCCS com Turn/World persistentes, adaptadores Node/IndexedDB/memória, quotas e backpressure, limpeza, recuperação de corrupção e isolamento por identidade/versões. Save, journal e consequências confirmadas não dependem dessas caches.
- **PARCIAL:** otimização geral de CPU/RSS. A redução de cálculos repetidos tem provas de equivalência e medições por variante; ganhos locais ou redução de alocações não certificam aceleração geral. Cobranças ainda fazem validação integral, com custo crescente; o heap não está totalmente paginado.
- **PENDENTE:** preparação de rotas/contextos económicos caros quando houver benefício medido; adaptação automática de horizonte; escalabilidade móvel real; poda durável de checkpoints históricos; maior isolamento de componentes ativos; profundidade cognitiva do planeador fora dos cálculos puros atuais.
- **NÃO INICIADO nesta fase:** gráficos, animação, ecrãs, arte, veículos físicos e novas mecânicas visuais.

Verificação final: **504/504 testes em 68 ficheiros**, tipos, conteúdo e build aprovados. Os ensaios corrigidos de **300/30 dias, 3.000/30 dias e 10.000/um dia passaram**; os 31 hashes diários de 300 coincidem entre execução contínua e retoma. A cidade de 3.000 terminou com 530 residentes com fome ≥90 (17,67%), após uma recaída a 1.762/2.984 no dia 23. A resposta alimentar continua parcial e não é uma recuperação sustentada certificada. 3.000/90 dias não foi executado. Estes resultados não certificam Android real nem crescimento ilimitado do histórico.

Prioridade seguinte: usar os relatórios de alimentação e resistência para distinguir capacidade, trabalho e acesso de defeitos de agendamento. Manter o CTS opt-in até a relação entre CPU total, latência e I/O justificar um default diferente. Não extrapolar a certificação dos mundos pequenos dos testes para milhares de cidadãos durante meses.

## Fase 08 — auditoria concluída; prioridades para a Fase 09

**AUDITADO:** 3.000 cidadãos por 60 dias; 61 fronteiras, 1.441 leituras horárias, seis processos e 40 casos longitudinais. Integridade e conservação nas fronteiras; recuperação final e replays 10→11/50→51 exatos. Nenhuma mecânica, balanceamento ou interface nova.

As prioridades seguintes são recomendações, ainda não implementadas:

1. Preservar as provas integrais de saves, RNG, scheduler, dinheiro e bens antes de qualquer alteração.
2. Reduzir custo/pico de checkpoint e exportação, e estudar consolidação segura do ledger e dos 3,14 milhões de recibos; não apagar deduplicação ou memória relevante.
3. Investigar adaptação/backoff e objetivos perante compra repetidamente impossível, usando os casos monetários observados, sem criar recursos gratuitos ou forçar sobrevivência.
4. Distinguir acesso físico sob inundação, reservas domésticas e horários de conclusão de refeições; não alterar prioridades globais por um snapshot matinal.
5. Localizar cópias/validações em população, deslocações e rendas com workloads equivalentes. O perfil isolado aponta validação de propriedades; não retirar validação de estado não tocado.
6. Adiar novas mecânicas, expansão de população, mortalidade adicional e CTS como default até tratar riscos medidos.

Limites: horas produtivas por unidade e motivos de cada intenção não foram registados integralmente; disco físico foi medido após o ensaio; journal/BCCS prolongados e Android real não foram medidos. Os relatórios distinguem esses limites dos 60 dias efetivamente concluídos. Ver `artifacts/phases/phase-08/report-07-recommendations.md`.

## Fase 09 — estado e limites

- **IMPLEMENTADO:** ARP opcional para ações 4/5, memória/backoff limitados, objetivo original preservado, procura causal limitada, alternativas conhecidas e reativação seletiva. Gatilhos automáticos de refeição falhada, partida recusada e salário efetivamente em atraso; execução por compra/viagem/contratação/trabalho/refeição reais.
- **TESTADO:** regressões de caixa zero, vaga local financiada, trabalho e consumo, salário em atraso, stock/rotas/tempo, ausência de omniscência, save/load, journal, rollback, continuidade nos três cérebros e exclusão 1–3. Totais e comandos atuais ficam nas evidências da fase.
- **PARCIAL:** cobertura automática de todos os futuros serviços vitais/importantes e recuperação geral de objetos/medicina/higiene. O valor `long` do modelo não equivale a planeamento operacional de longo prazo. Rotas materiais de ajuda/crédito/roubo não existem e não foram simuladas.
- **REJEITADO:** adoção incondicional das otimizações experimentais de validação/serialização sem ganho geral consistente. Os formatos e históricos canónicos foram conservados.
- **TESTADO em escala:** 1.000 e 10.000 habitantes durante um dia e 3.000 durante 30 dias. O replay 7→8 reproduziu o hash integral da trajetória. A suíte final passou 615 testes em 89 ficheiros. No fim do dia 30, 68,06% dos residentes tinham fome ≥90 às 07:00. Investigar os bloqueios de acesso e as decisões que afetam o consumo. O ensaio opcional de 60 dias com ARP fica pendente.

A prioridade seguinte é explicar a maior proporção de residentes com fome ≥90 em 570 das 720 horas comparadas. Verificar se o bloqueio da refeição permanece válido quando o cidadão volta a ter acesso e se chega a observar as alternativas disponíveis. Medir a construção do contexto sobre o mesmo checkpoint. Esta função ocupou 19,50% do tempo amostrado no replay do dia 7 ao 8. [Comparação alimentar](artifacts/phases/phase-09/paired-30d-observations.md) · [Perfil do replay](artifacts/phases/phase-09/replay-profile-attribution.json)

## Fase 10 — necessidades preditivas e despensa

Implementado no runtime por opção explícita `phase10`. A população pode prever a fome futura, adquirir alimento antes do fecho das lojas, guardar comida em casa e usar a reserva com o comércio fechado. A reserva, as viagens e a recuperação continuam após save/load. O ARP atua nos níveis 4 e 5. [Implementação e evidências](PHASE10.md)

A despensa é privada e a distribuição continua dependente de saldo, produção, stock e deslocação. O destino do stock após mudança de residência ou morte, o efeito isolado de cada componente na fome e a aferição com mais seeds são trabalho futuro. [Recomendações para a Fase 11](artifacts/phases/phase-10/recommendations-phase11.md)

## Fase 11 — orçamento doméstico

O workload `phase11` acrescenta orçamento, estratégias limitadas, validade e uma paragem de mercado na rotina de viagem. As quantidades conservam a propriedade e os ensaios validam transporte, desperdício e continuidade. O ensaio de 3.000 habitantes atingiu 60 dias, com restauro validado. O próximo passo de comportamento é reduzir a fome crítica e o desperdício preservando o ganho de viagens. A avaliação de restaurante aguarda um comércio real de refeições prontas. [Resultados e reprodução](PHASE11.md) · [Recomendações](artifacts/phases/phase-11/recommendations-phase12.md)
