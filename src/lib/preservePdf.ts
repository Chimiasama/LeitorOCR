import { degrees, PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import garamond from '@fontsource/eb-garamond/files/eb-garamond-latin-400-normal.woff?url';
import type { PageOcrResult } from '../types/ocr';

export async function addSearchableLayer(
  file: File,
  pdfProxy: PDFDocumentProxy,
  pages: PageOcrResult[],
  onProgress: (current: number, total: number) => void,
) {
  const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await (await fetch(garamond)).arrayBuffer(), { subset: true });
  const outputPages = pdf.getPages();
  const pageMap = new Map(pages.map((page) => [page.pageNumber, page]));
  const includedCount = outputPages.filter((_, index) => !pageMap.get(index + 1)?.excluded).length;
  if (outputPages.length > 0 && includedCount === 0) {
    throw new Error('Todas as páginas foram excluídas. Restaure ao menos uma para exportar.');
  }
  let processed = 0;
  for (const [index, output] of outputPages.entries()) {
    const data = pageMap.get(index + 1);
    if (data?.excluded) continue;
    onProgress(++processed, includedCount);
    if (!data || (data.status !== 'done' && !(data.status === 'image' && data.imageTextLayer)) || !data.textBlocks.length) continue;
    const page = await pdfProxy.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    const point = (x: number, y: number) => viewport.convertToPdfPoint(
      x * viewport.width / 1000,
      y * viewport.height / 1000,
    );
    drawSearchablePage(output, font, data.textBlocks, point);
  }
  for (let i = outputPages.length - 1; i >= 0; i--) {
    if (pageMap.get(i + 1)?.excluded) pdf.removePage(i);
  }
  return pdf.save({ useObjectStreams: true });
}

const LIGATURES: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
  '\u017F': 's',
  '\u2022': '-',
  '\u25CF': '-',
  '\u00A0': ' ',
};

function makeSafeTextForFont(font: PDFFont, raw: string): string {
  const normalized = raw
    .normalize('NFC')
    .replace(/[\uFB00-\uFB06\u017F\u2022\u25CF\u00A0]/gu, (ch) => LIGATURES[ch] ?? ch)
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/gu, '');
  let out = '';
  for (const ch of normalized) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += ' ';
    }
  }
  return out;
}

export function drawSearchablePage(
  output: PDFPage,
  font: PDFFont,
  blocks: PageOcrResult['textBlocks'],
  point: (x: number, y: number) => number[],
) {
  for (const block of blocks) {
    const manualLines = block.text.split('\n').filter((line) => line.trim());
    const lines = block.lines ?? manualLines.map((text, lineIndex) => {
      const height = (block.ymax - block.ymin) / manualLines.length;
      return { ...block, text, ymin: block.ymin + height * lineIndex, ymax: block.ymin + height * (lineIndex + 1) };
    });
    for (const line of lines) {
      const safeText = makeSafeTextForFont(font, line.text);
      if (!safeText.trim()) continue;
      const baseline = line.ymin + (line.ymax - line.ymin) * 0.84;
      const [x, y] = point(line.xmin, baseline);
      const [rightX, rightY] = point(line.xmax, baseline);
      const width = Math.hypot(rightX - x, rightY - y);
      const [topX, topY] = point(line.xmin, line.ymin);
      const [bottomX, bottomY] = point(line.xmin, line.ymax);
      const height = Math.hypot(bottomX - topX, bottomY - topY);
      const size = fittedSize(font, safeText, width, height);
      if (size <= 0) continue;
      output.drawText(safeText, {
        x, y, size, font, opacity: 0,
        rotate: degrees(Math.atan2(rightY - y, rightX - x) * 180 / Math.PI),
      });
    }
  }
}

function fittedSize(font: PDFFont, text: string, width: number, height: number) {
  try {
    return Math.min(height, width / Math.max(1, font.widthOfTextAtSize(text, 1)));
  } catch {
    return Math.min(height, width / Math.max(1, text.length * 0.5));
  }
}
