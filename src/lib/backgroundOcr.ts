import { Capacitor, registerPlugin } from '@capacitor/core';
import type { FontKey, LanguageMode, PageOcrResult, TextBlock } from '../types/ocr';
import { ocrPixelLimit } from './pdfStreamReader';
import { readingOrder } from './readingOrder';

interface Job {
  documentId: string;
  runId: string;
  pages: number[];
  language: string;
  font: FontKey;
  dpi: number;
  enhance: boolean;
  suppressWatermark?: boolean;
  pixelLimit: number;
  copyMs: number;
}

interface NativePage {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  width: number;
  height: number;
  hocr?: string;
  elapsedMs?: number;
  blank?: boolean;
  error?: string;
}

export interface BackgroundStatus {
  documentId?: string;
  runId: string;
  language: string;
  font: FontKey;
  running: boolean;
  total: number;
  copyMs?: number;
  results: NativePage[];
  error?: string;
}

export const backgroundAvailable = Capacitor.getPlatform() === 'android';
export const backgroundOcr = registerPlugin<{
  append(options: { data: string; first: boolean }): Promise<void>;
  start(options?: { job: Job }): Promise<void>;
  pause(): Promise<void>;
  status(options: { after: number }): Promise<BackgroundStatus>;
  clear(options: { documentId: string }): Promise<void>;
}>('BackgroundOcr');

export async function startBackgroundOcr(
  documentId: string, file: File, pages: number[], language: LanguageMode, font: FontKey,
  dpi: number, enhance: boolean, suppressWatermark: boolean,
) {
  const started = performance.now();
  const chunkSize = 256 * 1024;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(file.slice(offset, offset + chunkSize));
    });
    await backgroundOcr.append({ data, first: offset === 0 });
  }
  await backgroundOcr.start({ job: {
    documentId, pages, font, dpi, enhance, suppressWatermark, runId: crypto.randomUUID(),
    pixelLimit: ocrPixelLimit(dpi), copyMs: Math.round(performance.now() - started),
    language: language === 'pt-BR' ? 'por' : language === 'en' ? 'eng' : 'por+eng',
  } });
}

export function pageFromBackground(page: NativePage, job: BackgroundStatus): PageOcrResult {
  const { pageNumber, widthPt, heightPt } = page;
  const elements = new DOMParser().parseFromString(page.hocr ?? '', 'text/html');
  const textBlocks: TextBlock[] = Array.from(elements.querySelectorAll('.ocr_par')).flatMap((paragraph, index) => {
    const lines = Array.from(paragraph.querySelectorAll('.ocr_line, .ocrx_line')).flatMap((line) => {
      const match = line.getAttribute('title')?.match(/\bbbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
      const text = line.textContent?.trim().replace(/\s+/g, ' ');
      if (!match || !text) return [];
      const [, x1, y1, x2, y2] = match.map(Number);
      return [{ text, xmin: x1 / page.width * 1000, ymin: y1 / page.height * 1000,
        xmax: x2 / page.width * 1000, ymax: y2 / page.height * 1000 }];
    });
    if (!lines.length) return [];
    const confidence = Array.from(paragraph.querySelectorAll('.ocrx_word')).flatMap((word) => {
      const value = word.getAttribute('title')?.match(/\bx_wconf\s+(\d+)/);
      return value ? [Number(value[1])] : [];
    });
    return [{
      id: `ocr-${index}`, text: lines.map((line) => line.text).join(' '), lines,
      role: 'body', fontKey: job.font, fontWeight: 'normal', fontStyle: 'normal',
      alignment: 'left', colorHex: '#1A1817',
      fontSizePt: Math.max(5, (lines[0].ymax - lines[0].ymin) * heightPt / 1000),
      confidence: confidence.length ? confidence.reduce((a, b) => a + b, 0) / confidence.length : 0,
      xmin: Math.min(...lines.map((line) => line.xmin)), xmax: Math.max(...lines.map((line) => line.xmax)),
      ymin: Math.min(...lines.map((line) => line.ymin)), ymax: Math.max(...lines.map((line) => line.ymax)),
    }];
  });
  const errorMessage = page.error || (!textBlocks.length && !page.blank
    ? 'Nenhum texto encontrado. Confira a página ou marque como imagem.' : undefined);
  return {
    pageNumber, widthPt: widthPt || 595, heightPt: heightPt || 842,
    status: errorMessage ? 'error' : 'done', errorMessage, nativeRunId: job.runId,
    detectedLanguage: page.blank ? 'blank' : job.language,
    dominantFontFamily: job.font, paperTintHex: '#FFFFFF',
    illustrations: [], textBlocks: readingOrder(textBlocks),
  };
}
