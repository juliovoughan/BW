# Roadmap e estado real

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

## Parcial e limites

- Emprego: vagas de entrada e uma função qualificada por serviço nível 2, candidaturas, contratos e salários; sem progressão profissional completa, promoções ou escola técnica. O nível não provoca despedimento automático e o salário demonstrativo é igual nas duas funções.
- Economia: três bens, uma receita e mercados regionais; com frete externo abstrato; sem impostos, logística rodoviária geral, falências ou macroeconomia. Fornecedores têm reservas iniciais finitas e empregadores ainda podem esgotar fundos.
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
- Android: interface tátil e separação offline; sem pacote APK/Capacitor nem testes em hardware Android real.

## Ainda não iniciado

Veículos e transporte público; logística rodoviária geral; construção e mercado imobiliário; medicina/epidemiologia; crime, investigação e justiça; organizações com decisões próprias; magia, instituições ocultas e ilha amaldiçoada; envelhecimento e evolução demográfica; arte definitiva; áudio; interiores e vários pisos. A migração de vida 1 → 2 está implementada; migrações de futuras versões dependem dos formatos que vierem a existir.

## Próximas prioridades

1. Perfilar no navegador e em Android real; separar lotes em worker se o custo medido justificar.
2. Reforçar rotas e reserva de espaço: entradas de edifícios, interiores, ocupação e horários de serviços.
3. Corrigir o dimensionamento da produção regional identificado no ensaio de 3.000 habitantes: os cinco mercados esgotam pão mesmo com farinha e fundos. Medir procura por hora e planos alimentares; expandir produtividade, insolvência, fornecedores e progressão dos contratos qualificados sem criar dinheiro ou bens arbitrários.
4. Acrescentar produtores reais de evidência para mais personalidades e reputações, formação e consequências profissionais; validar semanas e meses de autonomia.
5. Expandir a compactação para histórico financeiro e biografias preservando auditoria, proveniência e obrigações; os recibos já possuem codificação exata opcional.
6. Criar editor de conteúdo/mapa e melhorar a cobertura narrativa com o autor.
7. Adicionar cache offline e empacotamento Capacitor, testando persistência em suspensões e atualizações.

## Riscos técnicos conhecidos

- Histórico de transações, memórias importantes e ocorrências cresce em sessões longas. A compactação dos recibos reduz a representação sem reduzir a quantidade de IDs; não existe descarte geral de histórico. Os recibos não podem ser apagados junto com o log sem um protocolo que impeça repetição de consequências.
- Saves JSON fazem cópia e validação síncrona. Isso pode causar pausa em dispositivos lentos; medir e usar worker/incremental quando necessário.
- Decisões coletivas são simplificações. É necessário validar consistência de resultados entre níveis cognitivos conforme os comportamentos cresçam.
- Histerese evita oscilação por distância, mas mudanças externas frequentes podem aumentar despertares de coortes.
- O terreno lógico e visual precisam de convergir para um único formato de mapas antes de expandir interiores e obstáculos complexos.
- Float de necessidades/ecologia é reproduzível no runtime testado; determinismo bit a bit entre engines JavaScript diferentes não foi certificado.
- Benchmarks neste container não estabelecem desempenho móvel. Ver [BENCHMARKS.md](BENCHMARKS.md).
- O scheduler central continua síncrono; grandes avanços podem bloquear a UI até existir trabalho dividido ou execução em worker. Os máximos observados e custos dos dois workloads estão no relatório de benchmarks.
