import type { FontKey, LanguageMode, TextBlock } from '../types/ocr';

export interface VisionSettings { folder: string; cpu: boolean }

declare global {
  interface Window {
    leitorocrVision?: {
      settings(): Promise<VisionSettings>;
      chooseFolder(): Promise<VisionSettings>;
      setCpu(cpu: boolean): Promise<VisionSettings>;
      recognize(image: string, segment: boolean, language: LanguageMode, review?: boolean, watermark?: boolean): Promise<string>;
      verifyText(image: string): Promise<string>;
      analyze(task: 'triage' | 'translate' | 'review', source: string, translation: string): Promise<string>;
      stop(): Promise<void>;
    };
  }
}

type VisionPage = { kind: 'text' | 'image' | 'blank'; blocks: TextBlock[] };

export function parseVisionOutput(output: string, heightPt: number, font: FontKey): VisionPage {
  const fenced = output.match(/```(?:json)?\s*([\s\S]*?)```/iu)?.[1];
  const source = (fenced ?? output).trim();
  const start = source.search(/[\[{]/u);
  const close = source[start] === '[' ? ']' : '}';
  let value: { kind?: unknown; blocks?: unknown };
  try {
    const parsed = JSON.parse(source.slice(start, source.lastIndexOf(close) + 1));
    value = Array.isArray(parsed) ? {
      kind: parsed.length === 0 || (parsed.length === 1 && typeof parsed[0]?.text === 'string' &&
        /^(?:\d{1,5}|[IVXLCDM]{1,8})$/iu.test(parsed[0].text.trim())) ? 'image' : 'text',
      blocks: parsed,
    } : parsed;
  } catch {
    throw new Error('O modelo visual devolveu uma transcrição incompleta. Tente a leitura detalhada ou um recorte.');
  }
  if (!value || !Array.isArray(value.blocks) || typeof value.kind !== 'string' || !['text', 'image', 'blank'].includes(value.kind)) {
    throw new Error('O modelo visual devolveu uma estrutura de página inválida.');
  }
  const blocks = value.blocks.map((entry, index): TextBlock => {
    const { bbox: legacyBox, bbox_2d: qwenBox, text } = entry ?? {};
    const bbox = qwenBox ?? legacyBox;
    if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite) ||
      typeof text !== 'string' || !text.trim() || bbox.some((coordinate) => coordinate < 0 || coordinate > 1000) ||
      bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) {
      throw new Error('O modelo devolveu uma caixa de texto inválida. Tente ler um recorte.');
    }
    const [xmin, ymin, xmax, ymax] = bbox;
    return {
      id: `visual-${index}`, xmin, ymin, xmax, ymax, text: text.trim(),
      role: 'body', fontKey: font, fontWeight: 'normal', fontStyle: 'normal',
      alignment: 'left', colorHex: '#1A1817', confidence: 0,
      fontSizePt: Math.max(5, Math.min(24, (ymax - ymin) * heightPt / 1000 / Math.max(1, text.trim().split('\n').length) * 0.75)),
    };
  });
  if (value.kind === 'blank' && blocks.length === 0) return { kind: 'blank', blocks };
  if (value.kind === 'image' && blocks.length <= 1 && blocks.every(({ text }) => /^(?:\d{1,5}|[IVXLCDM]{1,8})$/iu.test(text))) {
    return { kind: 'image', blocks };
  }
  if (!blocks.length) throw new Error('O modelo não localizou texto nem identificou a página como imagem.');
  return { kind: 'text', blocks };
}

export async function recognizeVision(image: string, heightPt: number, font: FontKey, language: LanguageMode, segment = false, review = false, watermark = false) {
  if (!window.leitorocrVision) throw new Error('A leitura visual está disponível na versão para Windows.');
  const result = parseVisionOutput(await window.leitorocrVision.recognize(image, segment, language, review, watermark), heightPt, font);
  if (!segment && !review && result.kind === 'text' && result.blocks.length <= 3 &&
    result.blocks.reduce((length, block) => length + block.text.length, 0) <= 45) {
    const verification = await window.leitorocrVision.verifyText(image);
    if (verification.trim() === 'NO') return { kind: 'image', blocks: [] };
  }
  return result;
}
