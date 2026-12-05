import type { TextBlock } from '../types/ocr';

export interface TranslationPage {
  blocks: TextBlock[];
  sources: Record<string, string>;
  deleted?: string[];
  reviews?: Record<string, { original: string; previousText: string; text: string; reason: string }>;
}

export function translationBlocks(original: TextBlock[], edition?: TranslationPage): TextBlock[] {
  original = original.filter(({ id }) => !edition?.deleted?.includes(id));
  const source = new Map(original.map((block) => [block.id, block]));
  const retained = (edition?.blocks ?? []).filter((block) => source.has(block.id));
  const known = new Set(retained.map(({ id }) => id));
  const blocks = [...retained];
  let successor: TextBlock | undefined;
  for (let i = original.length - 1; i >= 0; i--) {
    const block = original[i];
    if (!known.has(block.id)) {
      const translated = { ...block, text: '', formats: undefined, lines: undefined };
      blocks.splice(successor ? blocks.indexOf(successor) : blocks.length, 0, translated);
      successor = translated;
    } else {
      successor = retained.find(({ id }) => id === block.id);
    }
  }
  return blocks;
}

export function createTranslator() {
  const worker = new Worker(new URL('./translation.worker.ts', import.meta.url), { type: 'module' });
  let cancel: (() => void) | undefined;
  return {
    translate(text: string) {
      return new Promise<string>((resolve, reject) => {
        cancel = () => reject(new DOMException('Tradução pausada.', 'AbortError'));
        worker.onmessage = ({ data }: MessageEvent<{ text: string } | { error: string }>) => {
          cancel = undefined;
          if ('error' in data) reject(new Error(data.error));
          else resolve(data.text);
        };
        worker.onerror = (event) => {
          cancel = undefined;
          reject(new Error(event.message || 'Falha ao carregar o tradutor offline.'));
        };
        worker.postMessage(text);
      });
    },
    close() {
      worker.terminate();
      cancel?.();
      cancel = undefined;
    },
  };
}
