# Dados originais do ensaio

`main/` conserva progress/audit-config, as tentativas e controladores e os JSONL de diagnóstico. Estes últimos estão comprimidos em gzip; `raw-evidence-index.json`, no diretório pai, regista SHA256 e tamanho originais e comprimidos. Cada stream foi descomprimido e comparado ao hash de origem antes da selagem.

Não há blobs de World neste pacote. Os 61 checkpoints permanecem no diretório recuperável do ensaio, e existe um backup separado do último estado. Dados de leituras seletivas e perfis estão nos relatórios estruturados; os seus custos posteriores não entram no ensaio principal.

O coletor aceita JSONL.gz diretamente. Num checkout com dependências instaladas, pode reconstruir os agregados sem carregar um mundo:

```sh
node --import tsx tools/audit/phase08-report.ts --directory CAMINHO/phase-08/raw/main --reports NOVO_DIRETORIO
```

Não apontar o destino para um arquivo de fase selado. Os relatórios editoriais completos também incorporam os componentes de análise de comportamento, persistência e domínios, presentes no pacote. Caminhos relativos `attempts/…` e `audit/…` nas evidências originais são relativos a `raw/main/` neste pacote; caminhos absolutos identificam o workspace original.
