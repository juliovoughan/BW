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

## Parcial e limites

- Emprego: vagas de entrada, candidaturas, contratos e salários; sem qualificações avançadas, promoções ou escola técnica.
- Economia: três bens, uma receita e mercados regionais; sem impostos, transporte de carga, falências ou macroeconomia. Fornecedores têm reservas iniciais finitas e empregadores ainda podem esgotar fundos.
- Objetos: fixtures nas entradas dos edifícios para testar a engine; interiores e mobiliário editável não existem ainda. NPCs usam alimentação/economia autonomamente; uso geral de mobiliário é uma API, sem planeador autónomo completo.
- Traços: aquisição e proveniência persistem; catálogo completo de efeitos, oposição/substituição e evolução de personalidade ainda pendentes.
- Relações/conhecimento: afinidade, confiança, memórias e flags; sem rede de rumores, crenças completas ou personalidade evolutiva.
- Cérebros: algoritmos partilhados e promoção por 60 minutos após iniciar conversa; análise cognitiva e variedade de objetivos ainda simplificadas.
- Navegação: colisão/rota do jogador e deslocações lógicas dos NPCs; sem tráfego, carros ou interiores navegáveis.
- Mundo: cinco chunks regionais e uma cena costeira; sem streaming de terreno detalhado nem mapa completo da cidade.
- Ambiente/fauna: populações ecológicas agregadas e fogo preexistente; sem ignição, propagação entre regiões ou dois níveis cognitivos para animais.
- Saúde: valor básico e operação de morte/arquivo; sem doenças, tratamentos e mortalidade natural.
- Narrativa: exemplos e verificações estáticas; sem corpus grande e sem prova formal de alcançabilidade.
- Temas adultos: elegibilidade 18+, categorias, consentimento explícito e preferências pela API; sem menu/persistência de preferências e sem conteúdo demonstrativo explícito.
- Android: interface tátil e separação offline; sem pacote APK/Capacitor nem testes em hardware Android real.

## Ainda não iniciado

Veículos e transporte público; logística espacial; construção e mercado imobiliário; medicina/epidemiologia; crime, investigação e justiça; organizações com decisões próprias; magia, instituições ocultas e ilha amaldiçoada; envelhecimento e evolução demográfica; arte definitiva; áudio; interiores e vários pisos. Saves originais recebem uma extensão de vida explícita; migrações de versões futuras continuam pendentes.

## Próximas prioridades

1. Perfilar no navegador e em Android real; separar lotes em worker se o custo medido justificar.
2. Reforçar rotas e reserva de espaço: entradas de edifícios, interiores, ocupação e horários de serviços.
3. Expandir o ciclo económico existente com produtividade, insolvência, fornecedores e contratos qualificados.
4. Expandir necessidades/saúde e consequências sociais com testes de estabilidade de semanas e meses.
5. Compactar histórico financeiro e cidadãos mortos preservando proveniência e obrigações pendentes.
6. Criar editor de conteúdo/mapa e melhorar a cobertura narrativa com o autor.
7. Adicionar cache offline e empacotamento Capacitor, testando persistência em suspensões e atualizações.

## Riscos técnicos conhecidos

- Histórico de transações, memórias importantes e ocorrências cresce em sessões longas; não há compactação de longo prazo.
- Saves JSON fazem cópia e validação síncrona. Isso pode causar pausa em dispositivos lentos; medir e usar worker/incremental quando necessário.
- Decisões coletivas são simplificações. É necessário validar consistência de resultados entre níveis cognitivos conforme os comportamentos cresçam.
- Histerese evita oscilação por distância, mas mudanças externas frequentes podem aumentar despertares de coortes.
- O terreno lógico e visual precisam de convergir para um único formato de mapas antes de expandir interiores e obstáculos complexos.
- Float de necessidades/ecologia é reproduzível no runtime testado; determinismo bit a bit entre engines JavaScript diferentes não foi certificado.
- Benchmarks neste container não estabelecem desempenho móvel. Ver [BENCHMARKS.md](BENCHMARKS.md).
