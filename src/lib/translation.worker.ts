import { env, pipeline } from '@huggingface/transformers';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = false;
env.localModelPath = new URL('/translation/', self.location.href).href;
const wasm = env.backends.onnx.wasm!;
wasm.wasmPaths = new URL('/translation/runtime/', self.location.href).href;
wasm.numThreads = 1;
wasm.proxy = false;

function loadTranslator() {
  return pipeline('translation', 'opus', { device: 'wasm', dtype: 'q8', local_files_only: true });
}

let translator: ReturnType<typeof loadTranslator> | undefined;

self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    translator ??= loadTranslator().catch((error) => {
      translator = undefined;
      throw error;
    });
    const translate = await translator;
    async function translatePart(text: string): Promise<string> {
      if (!text.trim()) return text;
      const source = '>>pt_BR<< ' + text.trim();
      if (translate.tokenizer(source).input_ids.dims[1] > 180) {
        // Prefer a sentence boundary near the middle to keep each model request complete.
        const midpoint = Math.floor(text.length / 2);
        const boundaries = [...text.matchAll(/[.!?][”"')\]]?\s+|\s+/gu)];
        const nearby = boundaries.filter((match) =>
          match.index > text.length / 4 && match.index < text.length * 3 / 4);
        const sentence = nearby.filter((match) => /^[.!?]/u.test(match[0]));
        const candidates = sentence.length ? sentence : nearby;
        const cut = candidates.sort((a, b) =>
          Math.abs(a.index - midpoint) - Math.abs(b.index - midpoint))[0];
        const offset = cut ? cut.index + cut[0].length : midpoint;
        return (await translatePart(text.slice(0, offset))) + ' ' + (await translatePart(text.slice(offset)));
      }
      const [result] = await translate(source, { max_new_tokens: 512, num_beams: 2 } as NonNullable<Parameters<typeof translate>[1]>);
      if (!result || !('translation_text' in result)) throw new Error('Formato de tradução inválido.');
      const output = result.translation_text.trim();
      if (!output || translate.tokenizer(output).input_ids.dims[1] >= 510) {
        throw new Error('O tradutor retornou um trecho vazio ou incompleto.');
      }
      return output;
    }

    const lines = [];
    for (const line of data.split(/\r?\n/u)) lines.push(await translatePart(line));
    self.postMessage({ text: lines.join('\n') });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
