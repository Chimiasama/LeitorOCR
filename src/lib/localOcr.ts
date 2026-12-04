import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import type { FontKey, LanguageMode, TextBlock } from '../types/ocr';
import { readingOrder } from './readingOrder';
import type { OcrTimings } from './ocrDiagnostics';

type WorkerSlot = {
  engine?: { language: string; worker: Worker };
  queue: Promise<void>;
};

export const MAX_OCR_WORKERS = 10;
const slots: WorkerSlot[] = Array.from({ length: MAX_OCR_WORKERS }, () => ({ queue: Promise.resolve() }));

export function recognizePage(
  image: string,
  language: LanguageMode,
  width: number,
  height: number,
  heightPt: number,
  font: FontKey,
  segmentation: 'page' | 'paragraph' | 'sparse' = 'page',
  timings?: OcrTimings,
  workerIndex = 0,
): Promise<TextBlock[]> {
  const queuedAt = timings ? performance.now() : 0;
  const slot = slots[workerIndex];
  const task = slot.queue.then(async () => {
    const setupStart = timings ? performance.now() : 0;
    if (timings) timings.queueMs = setupStart - queuedAt;
    const langs = language === 'pt-BR' ? 'por' : language === 'en' ? 'eng' : 'por+eng';
    if (slot.engine?.language !== langs) {
      await slot.engine?.worker.terminate();
      slot.engine = undefined;
      const assets = new URL('ocr/', document.baseURI).href;
      const worker = await new Promise<Worker>((resolve, reject) => {
        void createWorker(langs, OEM.LSTM_ONLY, {
          workerPath,
          workerBlobURL: false,
          corePath: assets,
          langPath: assets,
          gzip: false,
          cacheMethod: 'none',
          errorHandler: (error) => reject(new Error(String(error))),
        }).then(resolve, reject);
      });
      slot.engine = { language: langs, worker };
    }

    const { worker } = slot.engine;
    await worker.setParameters({ tessedit_pageseg_mode: segmentation === 'paragraph' ? PSM.SINGLE_BLOCK : segmentation === 'sparse' ? PSM.SPARSE_TEXT : PSM.AUTO });
    const recognitionStart = timings ? performance.now() : 0;
    if (timings) timings.setupMs = recognitionStart - setupStart;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('A leitura desta página excedeu três minutos.')), 180_000);
    });
    const { data } = await Promise.race([worker.recognize(image, {}, { blocks: true }), deadline])
      .catch(async (error) => {
        slot.engine = undefined;
        await worker.terminate();
        throw error instanceof Error ? error : new Error(String(error));
      }).finally(() => {
        clearTimeout(timeout);
        if (timings) timings.recognitionMs = performance.now() - recognitionStart;
      });
    const layoutStart = timings ? performance.now() : 0;
    const paragraphs = (data.blocks ?? []).flatMap((block) => block.paragraphs);
    const coordinateBox = (box: {x0: number; x1: number; y0: number; y1: number}) => ({
      xmin: 1000 * box.x0 / width,
      xmax: 1000 * box.x1 / width,
      ymin: 1000 * box.y0 / height,
      ymax: 1000 * box.y1 / height,
    });
    const blocks = readingOrder(paragraphs.flatMap((paragraph, index): TextBlock[] => {
      const lines = paragraph.lines.filter((line) => line.text.trim());
      if (!lines.length) return [];
      const medianHeight = lines.map((line) => line.bbox.y1 - line.bbox.y0).sort((a, b) => a - b);
      return [{
        id: `ocr-${index}`,
        text: lines.map((line) => line.text.trim()).join(' '),
        lines: lines.map((line) => ({ text: line.text.trim(), ...coordinateBox(line.bbox) })),
        role: 'body',
        fontKey: font,
        fontWeight: 'normal',
        fontStyle: 'normal',
        alignment: 'left',
        fontSizePt: Math.max(5, medianHeight[Math.floor(medianHeight.length / 2)] * heightPt / height),
        colorHex: '#1A1817',
        confidence: paragraph.confidence,
        ...coordinateBox(paragraph.bbox),
      }];
    }));
    if (timings) timings.layoutMs = performance.now() - layoutStart;
    return blocks;
  });
  slot.queue = task.then(() => {}, () => {});
  return task;
}
