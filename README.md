# Blackwater Engine · Blackwater Bay Prototype

Protótipo original de uma engine de simulação persistente, determinística e independente da renderização. Blackwater Bay é uma pequena cidade costeira de Nova Jersey: os cidadãos adultos trabalham, descansam, procuram abrigo e mantêm memórias enquanto o ambiente e o relógio avançam.

O objetivo desta versão é demonstrar a fundação técnica. Não é o jogo completo descrito na visão de longo prazo.

## Executar

Requer Node.js 22.12+ (validado com Node 24) e npm.

```sh
npm ci
npm run dev
```

Abrir `http://localhost:5173`. Para abrir num navegador Android, executar no computador com `npm run dev -- --host 0.0.0.0` e visitar `http://IP_DO_COMPUTADOR:5173` no telemóvel na mesma rede, permitindo a porta no firewall. O endereço deve apontar para a máquina que executa o Vite; `localhost` no telemóvel aponta para o próprio telemóvel. Em Codex Cloud, usar o encaminhamento de portas disponibilizado pelo ambiente.

```sh
npm run check                    # tipos, testes, conteúdo e build
npm run test:browser             # teste real Chromium; inicia Vite se necessário
npm run build
npm run preview                 # servir dist, porta padrão 4173
npm run headless -- --population 300 --minutes 1440 --seed minha-cidade --save artifacts/cidade.save.json
npm run headless -- --load artifacts/cidade.save.json --minutes 1440
npm run inspect -- --load artifacts/cidade.save.json --id npc-00001
npm run validate:content
npm run validate:content -- --file caminho/pack.json --templates artifacts/novos-textos.json
npm run benchmark               # 100, 300, 1.000, 3.000 e 10.000 NPCs
```

O teste de browser usa `/usr/bin/chromium` por padrão; `CHROMIUM_PATH` permite escolher outro executável. Em máquinas sem Chromium, instalar o browser do Playwright (`npx playwright install chromium`) e definir o caminho, ou adaptar a opção do teste. As métricas executadas estão em [BENCHMARKS.md](BENCHMARKS.md).

O modo headless avança todo o período por padrão; acrescentar `--interruptible` permite parar no primeiro acontecimento relevante. `inspect` aceita também `--minutes`, `--population` e `--seed`; `npc-00001` é Mira Ward, a cidadã manual. O validador gera apenas textos/idiomas em falta num pack estruturalmente válido, exige um ficheiro de saída novo e continua a reportar os erros de cobertura até o autor preencher e incorporar os textos. O pack demonstrativo completo não gera templates em falta.

## Protótipo jogável

WASD/setas e controlos táteis movem o jogador. Cada deslocação consome minutos lógicos; a apresentação interpola a posição. Arrastar a cena desloca a câmara; a roda e os botões controlam o zoom. Selecionar um cidadão permite consultar o estado e conversar quando estiver próximo. A interface oferece avanço temporal, tempestade demonstrativa e save/load local. Os controlos exatos também aparecem no jogo.

O mundo não avança em tempo real enquanto o jogador fica parado. As ações WEGO fazem o relógio e as decisões pendentes avançarem. Uma ação longa pode parar num acontecimento relevante. O save usa IndexedDB no navegador e fica associado à origem/porta utilizada; limpar os dados do navegador remove-o. O painel técnico também permite exportar/importar o mesmo save JSON usado pelas ferramentas Node. A URL aceita `?population=300&seed=minha-cidade` para criar um cenário novo; a interface admite até 3.000 cidadãos e as ferramentas headless permitem cenários maiores.

## Funcionalidades reais

- Relógio lógico, streams de RNG independentes e fila temporal central com heap, prioridades, dependências, cancelamento, wake e limites contra loops.
- Estado serializável, comandos atómicos, conflitos de recursos, event bus tipado, auditoria de integridade e saves versionados.
- População adulta gerada com moradias e empregos coerentes; cidadãos manuais e procedurais usam os mesmos componentes.
- Três algoritmos partilhados de decisão, seleção por distância com histerese, promoção individual por 60 minutos após iniciar conversa, rotinas, necessidades, memória, deslocações abstratas e salários pagos por contas finitas.
- Cinco regiões persistentes; calendário, estações, duração dos dias, clima determinístico, tempestades, maré/inundação, solo, vegetação, evolução de fogo existente e fauna agregada simplificados.
- Eventos e textos em JSON, condições, escolhas, consequências persistentes, localização pt/en, preferências de conteúdo e validador de cobertura.
- Cena isométrica PixiJS v8 com arte programática original, ordenação por profundidade, luz diária, câmara e controlos desktop/toque.
- Ferramentas headless, inspeção de cidadãos, métricas e benchmarks reproduzíveis.

## Limitações

As rotinas dos NPCs representam deslocações e atividades em tempo lógico, sem navegação física completa, inclusive no nível cognitivo individual. Não há envelhecimento contínuo, natalidade, sistema médico completo, simulação macroeconómica, justiça, veículos, construção livre, organizações autónomas ou magia funcional. A morte e o arquivo existem como operação do núcleo; não há ainda um modelo epidemiológico ou de mortalidade natural. A ecologia é agregada: não há animais individuais, dois cérebros animais por distância, ignição ou propagação de fogo entre regiões.

O mapa visual é uma área costeira pequena; as outras regiões existem no estado lógico e nos painéis de observação. O emprego e as relações demonstram integrações limitadas, não motores sociais completos. A narrativa demonstrativa não contém conteúdo sexual explícito. Idioma e categorias permitidas/ocultas são opções da API narrativa, sem menu de preferências ou persistência dessas opções no save. As verificações de idade incidem sobre os personagens simulados.

O código foi preparado para browser e ferramentas Node, com persistência offline. O empacotamento Capacitor/Android, instalação PWA, cache de assets e perfil de desempenho em dispositivos reais ficam para expansão. A primeira instalação de dependências precisa de rede; o jogo em execução não usa APIs nem modelos generativos.

## Estrutura

```text
packages/core        estado, RNG, eventos, resolvedor, scheduler e saves
packages/simulation  população, cérebros, ambiente, navegação e runtime
packages/content     schemas, JSON, narrativa e cobertura
apps/game            PixiJS, HTML/CSS, input e inspeção gráfica
apps/tools           headless, inspeção e validação de conteúdo
tools/benchmark      cenários de escala e geração de relatórios
tests                integração e teste de browser
docs                 contratos de expansão
artifacts            resultados medidos
```

Ver [ARCHITECTURE.md](ARCHITECTURE.md), [DECISIONS.md](DECISIONS.md) e [ROADMAP.md](ROADMAP.md).

## Verificação desta entrega

Foram executados 98 testes automatizados, typecheck estrito, validação de conteúdo (zero erros/avisos) e build de produção. O [registo das verificações](artifacts/checks.log) contém os resultados. Há dois avisos de anotações da dependência Zod e um aviso de tamanho de bundle no build; a compilação conclui com sucesso.

O [teste Chromium](artifacts/browser-checks.json) verifica movimento por teclado/controlos de ponteiro, escolha social persistente, tempestade com abrigo, save/load IndexedDB após recarregar a página e layout móvel. A emulação móvel não substitui testes num Android real. Capturas: [desktop](artifacts/game-desktop.png) e [móvel](artifacts/game-mobile.png).

O [ensaio prolongado](artifacts/endurance.json) comparou oito dias ininterruptos com sete dias, save/load e mais um dia: os saves finais de 300 cidadãos são idênticos byte a byte. Os [benchmarks](BENCHMARKS.md) medem 100 a 10.000 cidadãos com auditoria de integridade, conservação monetária e zero erros do event bus. Foi preparada uma workflow de CI; a execução remota depende de o repositório ser colocado no GitHub.
