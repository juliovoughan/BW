# Fase 14 — Matriz de validação

Os ensaios abaixo são planos para as etapas autorizadas no futuro. A Etapa 14.0 congela a referência, executa `npm run check` e permite provas curtas do código atual. A matriz anterior de 300 habitantes × três dias × cinco seeds é histórica e está preservada. [Baseline](BASELINE.md) · [Matriz da Fase 13](../phase-13/planning-depth-comparison.json)

| População | Duração | Seeds | Finalidade | Obrigatório em |
| ---: | --- | --- | --- | --- |
| Até 10 | Até cruzar a condição em teste | Controladas, fixadas no teste | Reproduções e caminhos de runtime | 14.1–14.6 e 14.8; validar referência em 14.9 |
| 100 | 3 dias | 5 | Regressões rápidas | 14.7; subset para 14.2–14.6 conforme domínio |
| 300 | 7 dias | 5 | Diversidade e dia 4 | 14.7 |
| 1.000 | 7 dias | 3 | Escala intermédia, LOD e CPU/memória | 14.7 |
| 3.000 | Pelo menos 5 dias completos | Seed histórica | Diagnóstico emparelhado de viagens, fome e ARP | 14.1; repetir braços afetados em 14.2 |
| 3.000 | 7 dias | 2 | Economia urbana, abastecimento, determinismo | 14.7 |
| 10.000 | 1 dia | 1 | Stress | 14.7 |
| 3.000 | 30 dias | 1 | Resistência final | 14.7 |
| 3.000 | 60 dias | 1 | Acumulação de dados | Opcional em 14.7, com capacidade confirmada |

## Comparação

- **Comportamento:** fixar população inicial, relógio de arranque, cenário, horários, nutrição, taxas de necessidades, comandos, flags e a lista de seeds antes do primeiro braço. Preservar os dados das seeds que revelarem desvios. Fazer pares a partir de mundos novos equivalentes. Tratar o upgrade de um checkpoint como intervenção separada.
- **Desempenho:** distinguir repetições de uma seed de diversidade de seeds. Usar o mesmo ambiente e a mesma instrumentação, evitar concorrência pesada e alternar ordem dos braços. Definir repetições antes de medir e publicar amostras, mediana, dispersão e p95. Registar CPU, wall time, RSS, heap, save/checkpoint, disco/cache e picos observados com frequência de amostragem.
- **Continuidade:** comparar execução contínua, save/load e checkpoint/resume para a mesma política. Para cache, incluir quente, desativado, apagado antes do restauro, limpo durante execução e corrupção recuperável. Comparar save canónico, RNG e scheduler e seguir efeitos únicos de pagamento, compra, reservas e viagens. Para 14.3–14.6 usar também profundidades 1/3/5; exigir equivalência quando só variar a profundidade computacional.
- **Observação:** recolher séries horárias compactas de fome, população e marcos de deslocação; ligar compras, viagens e ocorrências ARP pelos IDs existentes. Medir recompensas e custos por tipo de ação com denominadores. Usar rastreios de atores selecionados por regras fixadas.
- **Interfaces e cargas:** 14.8 verifica protótipo, CLI, API, save portátil, checkpoint e versões históricas. 14.9 confere a proveniência ou reproduz pontos de controlo dirigidos.

## Capacidade, checkpoints e interrupção

Antes de iniciar, registar disco livre persistente, tmpfs, cgroup e RAM, cota de processo, configuração de duração, checkpoint e retenção. Usar um piloto com o mesmo workload para estimar espaço por dia, tamanho de checkpoint e espaço temporário de escrita/restauro. A capacidade reservada deve cobrir os artefactos vivos dos braços, a retenção confirmada e pelo menos uma gravação/restauração adicional com folga. Reavaliar a projeção a cada fronteira; parar antes de esgotar o destino. A tmpfs serve para experiências curtas com exportação imediata de evidência, pois consome memória e é volátil.

Usar runners retomáveis e destinos separados por variante. Conservar o log, a revisão, a seed, o hash, o manifesto, os últimos checkpoints verificados e os checkpoints de fronteira necessários ao replay. Ao interromper por integridade, divergência onde se exige equivalência, pressão de recursos, ausência de checkpoint válido ou falha de runtime, preservar os ficheiros e classificar pelo código de saída e pelo estado confirmado. Em caso de necessidade de redução, propor nova matriz explicitamente. [Preflight e replay histórico](14.0-audit/handoff-14.1.md) · [Bloqueios](BLOCKERS.md)

## 14.2 — Matriz aprovada

Em 29 de novembro de 2026, o utilizador aprovou a matriz e os gates do documento de revisão em `c01dfb0`. O par histórico urbano termina no dia 7, com verificação no dia 5. Um segundo par urbano usa outro seed até ao dia 5. A matriz de 300 habitantes cobre seis dias e cinco seeds em ambos os braços. São 14 execuções populacionais, além das regressões e dos pilotos. A configuração e a metodologia de denominadores, recuperação e exceções ficam congeladas nos documentos da etapa. [Configuração](14.2-stabilization/matrix.json) · [Desenho](14.2-stabilization/experiment-design.md)
