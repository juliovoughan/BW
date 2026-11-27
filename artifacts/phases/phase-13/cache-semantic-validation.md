# Validação das janelas de trabalho na admissão

O teste dirigido partiu do mesmo save em duas execuções. Às 07h00, `npc-00003` tinha um contrato no mercado de Coast, com turno de 06h30 a 17h00, e estava no local de trabalho. Na segunda execução, o cache foi preenchido com as janelas calculadas para o ator e com a respetiva chave correta. Só o limite da janela em curso foi alterado, de 1019 para 421 minutos lógicos. O formato da entrada permitia o acerto da chave nas duas versões do motor. Ambas avançaram 20 minutos desde o save original. Este é um teste dirigido e não faz parte dos ensaios de população. [Planeador](../../../packages/simulation/src/actions/derived-plan.ts) · [Testes](../../../tests/action13-boundary.test.ts)

| Código | Limite canónico, cache vazio | Limite canónico, janela alterada | SHA-256 após avançar |
| --- | ---: | ---: | --- |
| `e9b5642`, antes da validação semântica | 1019 | 421 | `ca158bb7661f408df7f24964366d439fe78bbe6dad079e872e3c0d5b0a412f0e` e `2f781a43a500d47fa0078fe6944139ab74092331a0b479e414feb8bf4cc5270c` |
| Com validação semântica | 1019 | 1019 | `ca158bb7661f408df7f24964366d439fe78bbe6dad079e872e3c0d5b0a412f0e` em ambas |

O planeador agora confirma a identidade do ator, o local de trabalho e a janela elegível perante o contrato antes de usar um acerto. Se a janela estiver desalinhada, a entrada desse ator é invalidada e recalculada. A execução com a janela alterada registou um acerto e uma invalidação e manteve a continuação da execução com cache vazio. [Validação antes da admissão](../../../packages/simulation/src/population/engine.ts)
