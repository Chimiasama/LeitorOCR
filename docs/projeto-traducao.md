# Edição traduzida de livros no LeitorOCR

No Windows, abra o PDF com sua revisão salva e escolha **Edição em português**. A edição usa os blocos do OCR revisado e conserva seus próprios textos, ordem de leitura e ajustes de posição e tamanho. O botão **Inglês** de cada bloco mostra o texto de origem.

**Traduzir página** preenche os blocos vazios da página atual. **Traduzir páginas com OCR** faz o mesmo para o livro. A tradução roda no processador e os blocos concluídos são salvos conforme ficam prontos. Use **Pausar tradução** para interromper e continue depois pelo mesmo botão de tradução. Termos de RPG podem ser corrigidos diretamente no editor. Se o texto inglês de um bloco existente mudar, a edição em português fica disponível para conferência.

**Exportar TXT em português** inclui marcadores para trechos pendentes. **Exportar PDF das páginas traduzidas** reconstrói o layout das páginas com tradução completa e inclui páginas de imagem. Confira o resultado quando a tradução ocupar mais espaço que a caixa original ou quando houver texto impresso sobre a arte.

O instalador inclui o OPUS-MT quantizado, preparado a partir do modelo de Helsinki-NLP com conversão ONNX publicada por Xenova. O tradutor roda em um worker com WebAssembly e recebe a indicação de português brasileiro. O aplicativo funciona offline após a instalação. O comando `npm run desktop:build` baixa os artefatos públicos do modelo durante a compilação e verifica seus hashes. O cache de compilação padrão é `.translation-cache`.
