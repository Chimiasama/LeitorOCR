import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import type { FontKey, LanguageMode, TextBlock } from '../types/ocr';
import { readingOrder } from './readingOrder';

let engine: { language: string; worker: Worker } | undefined;
let queue = Promise.resolve();

export function recognizePage(
  image: string,
  language: LanguageMode,
  width: number,
  height: number,
  heightPt: number,
  font: FontKey,
  crop = false,
): Promise<TextBlock[]> {
  const task = queue.then(async () => {
    const langs = language === 'pt-BR' ? 'por' : language === 'en' ? 'eng' : 'por+eng';
    if (engine?.language !== langs) {
      await engine?.worker.terminate();
      engine = undefined;
      const assets = new URL('ocr/', document.baseURI).href;
      const worker = await createWorker(langs, OEM.LSTM_ONLY, {
        workerPath,
        workerBlobURL: false,
        corePath: assets,
        langPath: assets,
        cacheMethod: 'none',
      });
      engine = { language: langs, worker };
    }

    const { worker } = engine;
    await worker.setParameters({ tessedit_pageseg_mode: crop ? PSM.SPARSE_TEXT : PSM.AUTO });
    const { data } = await worker.recognize(image, {}, { blocks: true });
    const paragraphs = (data.blocks ?? []).flatMap((block) => block.paragraphs);
    const coordinateBox = (box: {x0: number; x1: number; y0: number; y1: number}) => ({
      xmin: 1000 * box.x0 / width,
      xmax: 1000 * box.x1 / width,
      ymin: 1000 * box.y0 / height,
      ymax: 1000 * box.y1 / height,
    });
    return readingOrder(paragraphs.flatMap((paragraph, index): TextBlock[] => {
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
  });
  queue = task.then(() => {}, () => {});
  return task;
}
