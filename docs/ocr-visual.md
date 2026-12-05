# OCR visual local no Windows

O LeitorOCR inclui o motor llama.cpp para Windows x64. Para ativar a leitura visual, baixe um modelo multimodal GGUF e seu projetor visual GGUF na mesma pasta. O motor roda no próprio PC e os documentos ficam no dispositivo.

Por padrão, o Estúdio OCR usa o Tesseract. No Estúdio, abra **Configurar IA visual** para apontar para o modelo. Nas ações da página, use **Marcar para revisão visual** e depois **Revisar marcadas com IA**. Abra **Revisão visual** na página para comparar as linhas e aplicar ou descartar sugestões. O OCR original é alterado à medida que você aplica cada sugestão.

## Configuração

1. Crie uma pasta para o modelo, por exemplo `D:\Modelos\LeitorOCR\Qwen3-VL-8B`.
2. Baixe `Qwen3VL-8B-Instruct-Q4_K_M.gguf` e `mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf` da [página oficial do Qwen3-VL 8B GGUF](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/tree/main). Reserve cerca de 6 GB livres. Há uma [variante 2B](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/tree/main) para testar com cerca de 1,6 GB. Use o projetor da mesma variante.
3. No LeitorOCR, abra **Configurar IA visual** e clique em **Escolher pasta do modelo**. Para que o modelo faça a leitura principal, selecione **IA visual local (leitura direta)** no seletor de motor. Deixe nessa pasta apenas o par de arquivos GGUF que quer usar.
4. Abra um PDF, marque um intervalo e inicie o OCR. O modo experimental processa uma página por vez e carrega o modelo para cada leitura. Mede primeiro num intervalo curto no teu PC.
5. Se o motor apresentar erro ao usar a placa de vídeo, teste **Usar apenas o processador**. Uma mensagem de DLL ausente pode indicar que falta o [Microsoft Visual C++ Redistributable x64](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist).

A leitura visual também responde à leitura detalhada e ao OCR de áreas marcadas. Quando a transcrição tem poucos caracteres, o modelo faz uma segunda conferência para distinguir escrita de objetos da ilustração. Páginas identificadas como ilustrações mantêm a imagem, e um número de página reconhecido pode entrar na camada de texto invisível. Para manter a aparência do scan, escolha **PDF pesquisável**. Revise a ordem, os nomes e as caixas propostas antes da exportação. A opção **Tesseract** fica disponível para comparar resultados na mesma edição de desktop.

**Buscar e revisar problemas com IA** procura sinais de extração incorreta e volta à imagem automaticamente. Se a citação suspeita corresponder a um único bloco, o app relê a região com margem e maior resolução. Quando a posição é ambígua, a releitura abrange a página. Use **Só revisão por IA** para localizar as sugestões na lista.

Para recuperar um parágrafo ausente, abra **Recuperar trecho**, desenhe a seleção e clique em **Ler seleção com IA**. Confira as linhas sugeridas antes de inseri-las. **Revisão IA**, na barra da página, permite marcar páginas manualmente para a releitura em lote.

Para texto sobre uma marca-d’água ou ilustração, desenhe um recorte e use **Texto sobre imagem**. O app lê o original e uma cópia temporária com o fundo colorido atenuado. Em **Conferir sugestões** ele mostra quando as duas leituras coincidem e permite escolher entre elas quando divergem. A arte do PDF permanece intacta. Para fundos escuros ou em escala de cinza, use recortes mais estreitos e confira as sugestões contra a imagem.

Em **Configurações de leitura**, ajuste a resolução, o contraste e a atenuação de marca-d’água separadamente. **Leitura detalhada** continua disponível na página para reforçar o contraste e usar pelo menos 360 DPI. Em recortes com indícios de erro ou baixa confiança, o Tesseract compara a leitura original com a de fundo atenuado. Ao reler um bloco já editado, confira a sugestão e aplique o texto só quando estiver satisfeito.
