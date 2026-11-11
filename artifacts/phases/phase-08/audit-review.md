# Revisão independente — Fase 08

O ensaio de **3.000 habitantes/60 dias está concluído**. Foram conferidos61 limites diários,1.441 endpoints horários,40 atores acompanhados e seis processos sequenciais de10 dias. Não houve carga ou simulação de qualquer mundo nesta revisão; só foram escritos os dois ficheiros desta revisão.

O código de `packages` e `apps` é idêntico à referência `999fc2f`; a impressão digital do runtime mantém-se. As alterações desta fase pertencem a ferramentas, observação, testes e relatórios. O baseline capturado aprovou504 testes; o resultado da suíte final pertence aos ficheiros do coordenador e não é antecipado por esta revisão.

## Integridade e continuidade

- O readback do dia 60 reproduziu todo o hash e os370.947.442 bytes.
- Os percursos10→11 e50→51 reproduziram hashes e bytes integrais, com RNG/scheduler e conservação verificados.
- As31 fronteiras0–30 coincidem com a referência preservada da Fase07.
- As primeiras cinco tentativas `INCOMPLETE` terminaram pelo limite planeado de dez dias; não são falhas da engine.

Estas provas são fortes para os percursos exercitados. Não equivalem a uma segunda execução contínua60 dias nem a prova formal de todos os comandos possíveis. Não foi encontrado nesta revisão um defeito técnico bloqueante da engine.

## Consistência científica

Os5,91% de endpoints críticos são exposição **amostrada**, não uma integral de horas contínuas de fome. A cauda monetária com centenas de endpoints consecutivos é distinta do pico matinal e dos episódios de inundação. Repetir atividades e acumular tentativas mostra execução ativa sem progresso, não um cidadão necessariamente congelado pelo scheduler. Stock regional e dinheiro não bastam para provar elegibilidade física imediata de uma compra.

As tentativas de refeição observadas correspondem à conclusão anterior e ao comando `economic.consume` na mesma proposta individual da população. A revisão do código não encontrou uma dupla contagem evidente dessa atribuição. A igualdade entre consumo canónico e notificações agregadas é consistente, mas o motivo exato de cada intenção não foi persistido.

CPU do processo, parede inclusiva por tarefa, RSS lifetime e amostras de heap são medidas diferentes. Não se somam tarefas/resolver/população como parcelas exclusivas de CPU. O máximo do SO é5.244.928.000 bytes; a maior amostra periódica é ligeiramente inferior, como esperado de amostragem. Não se comprovou leak apenas pelo RSS.

A atribuição correta é **85,82% para ledger+recibos**, enquanto ledger+`world.life` inteiro é aproximadamente86,9%. Os3.001 atores development incluem o jogador, coexistindo com3.000 cidadãos; não demonstram um NPC duplicado.

Journal, arquivo frio e BCCS estavam inativos na configuração normal. A ausência de operações não é um ganho de latência zero. Medições de reconstrução e controlos realizados em10/11 Nov permanecem separados do principal de5Nov.

## Limites de cobertura

A reconstrução de presença laboral às07:00 está fora do turno ordinário08–16; não mede horas produtivas de todo o dia. Disk físico foi medido depois, não diariamente. A amostra de40 cidadãos é determinística e não probabilística. Android físico, CPU exclusiva de todos os motores e motivos de rotina não persistidos permanecem não medidos. Essas limitações devem acompanhar a conclusão, sem apagar o sucesso dos60 dias.

## Itens de encerramento comunicados

1. Resolvido: as medianas derivadas foram regeneradas com média dos dois valores centrais quando N é par. A janela 1–10 coincide exatamente com a análise especializada: 2.236,303627 ms por turno e 72.565,282 ms por dia. Os dados brutos não foram alterados.
2. Resolvido: o coordenador preservou a captura original em `run-manifest-launch.json` e atualizou o manifesto final para `PASSED`, com fronteira final e quatro referências de recuperação em `endurance-status.json`.
3. Resolvido: os sete relatórios foram regenerados com as análises completas, casos e referências. As sete categorias de recomendações apresentam evidência, causa provável, benefício, risco, esforço e prioridade. Não foram implementadas.

Esta é uma revisão datada. O JSON anexo contém os critérios, hashes dos inputs e estados dos itens. O resultado da suíte final e a verificação dos arquivos históricos pertencem ao encerramento do coordenador. Nenhuma recomendação foi implementada por este revisor.

## Verificação final das interpretações

A revisão independente recalculou as quatro medianas pareadas do controlo CTS: +0,62%, +31,73%, +12,07% e +46,77% de CPU. Elas diferem legitimamente das razões das medianas absolutas, pois o pareamento ocorre antes da agregação. Não se certifica melhoria com esse controlo pequeno e ruidoso.

O código do replay confirma que a amostragem V8 envolve o avanço e os yields cooperativos; carga, validação e exportação ficam fora. A atribuição por frames continua heurística e não é CPU exata de cada motor nos 60 dias.

Não restam bloqueios científicos identificados por esta revisão. As limitações acima permanecem; o coordenador ainda deve anexar o resultado realmente executado da suíte final e verificar os manifestos históricos antes de encerrar.
