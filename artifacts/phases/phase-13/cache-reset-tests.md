# Verificações da reconstrução

- A limpeza remove janelas derivadas de turno. O contrato, o save completo e o snapshot RNG permanecem iguais no instante da limpeza.
- O teste de compra guarda um checkpoint com o filho de aproximação em viagem. O restauro sem memória quente preserva o ID da viagem, conclui a compra de uma unidade e verifica um único débito. As duas continuações resultam no mesmo save.
- A migração dirigida de um save `phase12` mantém o ficheiro de origem intacto. A viagem `journey:1` e a compra já admitida conservam os seus IDs após converter para `phase13`. A chegada conclui uma compra de 200 cents. [Evidência da migração](migration-continuity.json)
- O teste da ordem de viagem do jogador limpa o cache e reinicia a partir do save. A viagem chega com o mesmo ID e a mesma continuação.
- A verificação em BCCS real reabre um segmento persistido, compara acertos com uma execução sem armazenamento quente e limpa o cache durante o ensaio. Corrupção de conteúdo e entradas incompatíveis devolvem miss recuperável.
- Um prazo errado numa entrada com a chave e o formato corretos é rejeitado pela validação contra o contrato. A continuação reproduz o save sem cache. [Reprodução e validação semântica](cache-semantic-validation.md)

[Testes de fronteira](../../../tests/action13-boundary.test.ts) · [Testes de cache e execução](../../../tests/action13-cache.test.ts) · [Contrato de cache](cache-schema.md)
