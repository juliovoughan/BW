# 14.9 · Decisão de adoção de BW14-CACHE-001

O cache experimental de sequências e rotas permanece manual e opt-in. O anfitrião pode fornecer `actionSequence` ou `personRouteMemo` pela API de simulação. A app mantém o default `phase04`.

Resultados anteriores fornecidos para esta revisão. Na 14.6, o reaproveitamento foi de 47 a 81 decisões em cerca de 3.000. Na 14.7, a variante com cache ficou 5,4% a 5,5% mais lenta no cenário de 3.000 habitantes. Esses ensaios ficaram fora desta execução. Os resultados sustentam manter a ativação experimental, com `BW14-CACHE-001` parcial. [Opções do runtime](../../../../packages/simulation/src/runtime.ts) · [Auditoria de cache](../14.0-audit/cache-audit.md)
