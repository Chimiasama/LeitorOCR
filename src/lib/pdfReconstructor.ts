import { styledText } from './textFormatting';
import type { TextEffects } from '../types/ocr';
import { drawSearchablePage } from './preservePdf';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type * as pdfjsLib from 'pdfjs-dist';
import { FONT_MAP, resolveFontKey } from './fontCatalog';
import { cleanIndexLeaders, normalizeTextBlocksLayout } from './layoutNormalizer';
import type { ExportMode, FontKey, PageOcrResult } from '../types/ocr';

function hexToRgb(hex: string | undefined, fallback = { r: 0.1, g: 0.1, b: 0.1 }) {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex.trim())) {
    return rgb(fallback.r, fallback.g, fallback.b);
  }
  const clean = hex.trim().slice(1);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

const fontBytesCache = new Map<string, ArrayBuffer>();

async function fetchFontBytes(url: string): Promise<ArrayBuffer> {
  const cached = fontBytesCache.get(url);
  if (cached) return cached;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Falha ao carregar fonte local: ${url}`);
  }
  const buf = await res.arrayBuffer();
  fontBytesCache.set(url, buf);
  return buf;
}

function makeSafeTextForFont(text: string, font: PDFFont, fallbackFont: PDFFont): { text: string; useFont: PDFFont } {
  const normalized = cleanIndexLeaders(text).replace(/\r\n/g, '\n').replace(/\u017f/g, 's');
  try {
    font.encodeText(normalized);
    return { text: normalized, useFont: font };
  } catch {
    try {
      fallbackFont.encodeText(normalized);
      return { text: normalized, useFont: fallbackFont };
    } catch {
      let safe = '';
      for (const ch of normalized) {
        if (ch === '\n') {
          safe += '\n';
          continue;
        }
        try {
          fallbackFont.encodeText(ch);
          safe += ch;
        } catch {
          safe += ' ';
        }
      }
      return { text: safe, useFont: fallbackFont };
    }
  }
}

function measureWidthSafe(font: PDFFont, text: string, fontSize: number): number {
  try {
    return font.widthOfTextAtSize(text, fontSize);
  } catch {
    return text.length * fontSize * 0.52;
  }
}

type PdfTextRun = { text: string; useFont: PDFFont; underline: boolean; strikethrough: boolean };
type PdfTextToken = { runs: PdfTextRun[]; kind: 'word' | 'space' | 'newline' };

function wrapFormattedLines(tokens: PdfTextToken[], fontSize: number, maxWidth: number) {
  const lines: PdfTextRun[][] = [[]];
  let spaces: PdfTextRun[] = [];
  let width = 0;
  const nextLine = () => { lines.push([]); spaces = []; width = 0; };
  const measure = (runs: PdfTextRun[]) => runs.reduce((total, run) => total + measureWidthSafe(run.useFont, run.text, fontSize), 0);
  for (const { runs, kind } of tokens) {
    if (kind === 'newline') { nextLine(); continue; }
    if (kind === 'space') { if (width) spaces = runs; continue; }
    const wordWidth = measure(runs);
    if (width && width + measure(spaces) + wordWidth > maxWidth) nextLine();
    lines[lines.length - 1].push(...spaces);
    width += measure(spaces);
    spaces = [];
    if (wordWidth <= maxWidth) {
      lines[lines.length - 1].push(...runs);
      width += wordWidth;
      continue;
    }
    for (const run of runs) {
      let chunk = '';
      for (const character of run.text) {
        if (width + measureWidthSafe(run.useFont, chunk + character, fontSize) > maxWidth && (width || chunk)) {
          if (chunk) lines[lines.length - 1].push({ ...run, text: chunk });
          nextLine();
          chunk = '';
        }
        chunk += character;
      }
      if (chunk) {
        lines[lines.length - 1].push({ ...run, text: chunk });
        width += measureWidthSafe(run.useFont, chunk, fontSize);
      }
    }
  }
  return lines;
}

function wrapTextLines(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      // Break ultra-long unspaced tokens (like URLs or long dot leaders) if wider than maxWidth
      if (measureWidthSafe(font, word, fontSize) > maxWidth) {
        if (currentLine) {
          lines.push(currentLine);
          currentLine = '';
        }
        let chunk = '';
        for (const ch of word) {
          const cand = chunk + ch;
          if (measureWidthSafe(font, cand, fontSize) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk = cand;
          }
        }
        currentLine = chunk;
        continue;
      }

      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (measureWidthSafe(font, candidate, fontSize) <= maxWidth || !currentLine) {
        currentLine = candidate;
      } else {
        lines.push(currentLine);
        currentLine = word;
      }
    }
    if (currentLine) {
      lines.push(currentLine);
    }
  }
  return lines;
}

/**
 * Checks if a canvas is predominantly grayscale ink; if so, converts pixels to pure grayscale
 * so JPEG encoding uses minimal chroma bandwidth (~35-45% smaller file size).
 */
function optimizeGrayscaleIfMonochrome(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const totalPixels = width * height;
  const stride = Math.max(1, Math.floor(totalPixels / 2500));

  let maxSpread = 0;
  let colorSamples = 0;
  for (let p = 0; p < totalPixels; p += stride) {
    const i = p * 4;
    const spread = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
    if (spread > maxSpread) maxSpread = spread;
    if (spread > 22) colorSamples++;
  }

  // Only convert if virtually monochrome (< 1.5% colored pixels)
  if (colorSamples / Math.max(1, totalPixels / stride) < 0.015 && maxSpread < 45) {
    for (let i = 0; i < data.length; i += 4) {
      const lum = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
      data[i] = lum;
      data[i + 1] = lum;
      data[i + 2] = lum;
    }
    ctx.putImageData(imgData, 0, 0);
  }
}

async function renderPageToCanvas(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  targetDpi = 165,
): Promise<{ canvas: HTMLCanvasElement; widthPt: number; heightPt: number }> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(targetDpi / 72, 1650 / Math.max(baseViewport.width, baseViewport.height));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) {
    page.cleanup();
    throw new Error('Contexto 2D indisponível para renderização.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, canvas, viewport }).promise;
  page.cleanup();

  return { canvas, widthPt: baseViewport.width, heightPt: baseViewport.height };
}

/**
 * Crops an illustration region and encodes as compact high-efficiency JPEG (instead of bloated 24-bit RGBA PNG),
 * cleaning out any intersecting text-block rectangles first.
 */
async function cropCanvasRegionJpeg(
  sourceCanvas: HTMLCanvasElement,
  ymin: number,
  xmin: number,
  ymax: number,
  xmax: number,
  paperTintHex: string,
  textBlocks: Array<{ ymin: number; xmin: number; ymax: number; xmax: number }>,
): Promise<Uint8Array | null> {
  const sx = Math.max(0, Math.floor((xmin / 1000) * sourceCanvas.width));
  const sy = Math.max(0, Math.floor((ymin / 1000) * sourceCanvas.height));
  const ex = Math.min(sourceCanvas.width, Math.ceil((xmax / 1000) * sourceCanvas.width));
  const ey = Math.min(sourceCanvas.height, Math.ceil((ymax / 1000) * sourceCanvas.height));
  const sw = ex - sx;
  const sh = ey - sy;

  if (sw < 4 || sh < 4) return null;

  // Cap crop dimensions to ~1100px longest side to keep PDF file size compact & crisp
  const maxCropDim = Math.max(sw, sh);
  const downscale = maxCropDim > 1100 ? 1100 / maxCropDim : 1;

  const crop = document.createElement('canvas');
  crop.width = Math.max(1, Math.round(sw * downscale));
  crop.height = Math.max(1, Math.round(sh * downscale));
  const ctx = crop.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) return null;

  ctx.fillStyle = /^#[0-9a-fA-F]{6}$/.test(paperTintHex) ? paperTintHex : '#FFFFFF';
  ctx.fillRect(0, 0, crop.width, crop.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, crop.width, crop.height);

  // Clean out any scanned text rectangles intersecting this illustration
  ctx.fillStyle = /^#[0-9a-fA-F]{6}$/.test(paperTintHex) ? paperTintHex : '#FCFBF7';
  for (const blk of textBlocks) {
    const bx0 = Math.floor(((blk.xmin / 1000) * sourceCanvas.width - sx) * downscale) - 2;
    const by0 = Math.floor(((blk.ymin / 1000) * sourceCanvas.height - sy) * downscale) - 2;
    const bx1 = Math.ceil(((blk.xmax / 1000) * sourceCanvas.width - sx) * downscale) + 2;
    const by1 = Math.ceil(((blk.ymax / 1000) * sourceCanvas.height - sy) * downscale) + 2;
    const ix0 = Math.max(0, bx0);
    const iy0 = Math.max(0, by0);
    const ix1 = Math.min(crop.width, bx1);
    const iy1 = Math.min(crop.height, by1);
    if (ix1 > ix0 && iy1 > iy0) {
      ctx.fillRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
    }
  }

  optimizeGrayscaleIfMonochrome(ctx, crop.width, crop.height);

  const blob = await new Promise<Blob | null>((resolve) => crop.toBlob(resolve, 'image/jpeg', 0.76));
  crop.width = 0;
  crop.height = 0;
  if (!blob) return null;
  const buf = await blob.arrayBuffer();
  return new Uint8Array(buf);
}

export interface BuildPdfOptions {
  pdfProxy: pdfjsLib.PDFDocumentProxy;
  pages: PageOcrResult[];
  mode: ExportMode;
  globalFontOverride: FontKey | 'auto';
  onProgress?: (current: number, total: number) => void;
}

export async function buildFaithfulPdf({
  pdfProxy,
  pages,
  mode,
  globalFontOverride,
  onProgress,
}: BuildPdfOptions): Promise<Uint8Array> {
  const outDoc = await PDFDocument.create();
  outDoc.registerFontkit(fontkit);
  outDoc.setProducer('FolioOCR Studio');
  outDoc.setCreator('FolioOCR Studio — Reconstrução Tipográfica');

  const embeddedFonts = new Map<string, PDFFont>();

  async function getEmbeddedFont(fontKey: FontKey, weight: 'normal' | 'bold', style: 'normal' | 'italic'): Promise<PDFFont> {
    const resolved = resolveFontKey(fontKey);
    const variant = style === 'italic' ? 'italic' : weight === 'bold' ? 'bold' : 'regular';
    const cacheKey = `${resolved}:${variant}`;
    const existing = embeddedFonts.get(cacheKey);
    if (existing) return existing;

    const entry = FONT_MAP[resolved];
    const url = entry.urls[variant] || entry.urls.regular;
    const bytes = await fetchFontBytes(url);
    const font = await outDoc.embedFont(bytes, { subset: true });
    embeddedFonts.set(cacheKey, font);
    return font;
  }

  const fallbackFont = await getEmbeddedFont('eb-garamond', 'normal', 'normal');

  const exportPages = pages
    .filter((p) => !p.excluded && (mode === 'searchable-overlay' || p.status === 'done' || p.status === 'error' || p.status === 'image'))
    .sort((a, b) => a.pageNumber - b.pageNumber);

  if (exportPages.length === 0) {
    throw new Error('Nenhuma página processada disponível para exportação.');
  }

  for (let i = 0; i < exportPages.length; i++) {
    const pageData = exportPages[i];
    onProgress?.(i + 1, exportPages.length);

    const needsBitmap =
      mode === 'searchable-overlay' ||
      (pageData.status === 'error' || pageData.status === 'image') ||
      pageData.illustrations.length > 0;

    let widthPt = pageData.widthPt || 595;
    let heightPt = pageData.heightPt || 842;

    // Text-only reconstructed pages require zero bitmaps -> tiny crisp vector PDF!
    let canvas: HTMLCanvasElement | null = null;
    if (needsBitmap) {
      const targetDpi = mode === 'searchable-overlay' || (pageData.status === 'error' || pageData.status === 'image') ? 140 : 170;
      const rendered = await renderPageToCanvas(pdfProxy, pageData.pageNumber, targetDpi);
      canvas = rendered.canvas;
      widthPt = rendered.widthPt;
      heightPt = rendered.heightPt;
    }

    const pdfPage = outDoc.addPage([widthPt, heightPt]);
    const normalizedBlocks = mode === 'searchable-overlay'
      ? pageData.textBlocks
      : normalizeTextBlocksLayout(pageData.textBlocks);

    if (mode === 'searchable-overlay' || (pageData.status === 'error' || pageData.status === 'image')) {
      if (canvas) {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) optimizeGrayscaleIfMonochrome(ctx, canvas.width, canvas.height);

        const jpegBlob = await new Promise<Blob | null>((resolve) =>
          canvas!.toBlob(resolve, 'image/jpeg', 0.72),
        );
        if (jpegBlob) {
          const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
          const embeddedImg = await outDoc.embedJpg(jpegBytes);
          pdfPage.drawImage(embeddedImg, {
            x: 0,
            y: 0,
            width: widthPt,
            height: heightPt,
          });
        }
        canvas.width = 0;
        canvas.height = 0;
      }
      if ((pageData.status === 'done' && mode === 'searchable-overlay') || (pageData.status === 'image' && pageData.imageTextLayer)) {
        drawSearchablePage(pdfPage, fallbackFont, normalizedBlocks, (x, y) => [
          x * widthPt / 1000, heightPt - y * heightPt / 1000,
        ]);
      }
      continue;
    } else {
      // Pass 1: Clean archival paper background + cropped compact JPEG illustrations
      const paperColor = hexToRgb(pageData.paperTintHex, { r: 0.99, g: 0.985, b: 0.97 });
      pdfPage.drawRectangle({
        x: 0,
        y: 0,
        width: widthPt,
        height: heightPt,
        color: paperColor,
      });

      if (canvas) {
        for (const ill of pageData.illustrations) {
          const jpgBytes = await cropCanvasRegionJpeg(
            canvas,
            ill.ymin,
            ill.xmin,
            ill.ymax,
            ill.xmax,
            pageData.paperTintHex,
            normalizedBlocks,
          );
          if (!jpgBytes) continue;
          const embeddedIll = await outDoc.embedJpg(jpgBytes);
          const x = (ill.xmin / 1000) * widthPt;
          const w = Math.max(4, ((ill.xmax - ill.xmin) / 1000) * widthPt);
          const h = Math.max(4, ((ill.ymax - ill.ymin) / 1000) * heightPt);
          const y = heightPt - (ill.ymax / 1000) * heightPt;

          pdfPage.drawImage(embeddedIll, { x, y, width: w, height: h });
        }
        canvas.width = 0;
        canvas.height = 0;
      }

      // Pass 1B: Clear ALL text block regions FIRST before any text is drawn,
      // so later blocks NEVER erase earlier blocks' text!
      for (const block of normalizedBlocks) {
        const boxX = (block.xmin / 1000) * widthPt;
        const boxW = Math.max(16, ((block.xmax - block.xmin) / 1000) * widthPt);
        const boxTopY = heightPt - (block.ymin / 1000) * heightPt;
        const boxH = Math.max(8, ((block.ymax - block.ymin) / 1000) * heightPt);
        pdfPage.drawRectangle({
          x: Math.max(0, boxX),
          y: Math.max(0, boxTopY - boxH),
          width: Math.min(boxW, widthPt - boxX),
          height: boxH,
          color: paperColor,
        });
      }
    }

    // Pass 2: Draw ALL vector text blocks cleanly without overlapping margins or neighbors
    for (const block of normalizedBlocks) {
      const targetFontKey = globalFontOverride !== 'auto' ? globalFontOverride : block.fontKey;
      const requestedFont = await getEmbeddedFont(targetFontKey, block.fontWeight, block.fontStyle);
      const { text: safeText, useFont } = makeSafeTextForFont(block.text, requestedFont, fallbackFont);
      if (!safeText.trim()) continue;

      const boxX = Math.max(8, (block.xmin / 1000) * widthPt);
      const maxAllowableW = Math.max(16, widthPt - boxX - 8);
      const boxW = Math.min(maxAllowableW, Math.max(16, ((block.xmax - block.xmin) / 1000) * widthPt));
      const boxTopY = heightPt - (block.ymin / 1000) * heightPt;
      const boxH = Math.max(8, ((block.ymax - block.ymin) / 1000) * heightPt);

      let fontSize = Math.max(5.5, Math.min(64, block.fontSizePt || 11));
      let formattedTokens: PdfTextToken[] | undefined;
      if (block.formats?.length) {
        const tokens = [...block.text.matchAll(/\r?\n|[^\S\r\n]+|[^\s]+|\r/gu)];
        const parts = styledText(block, tokens.flatMap((token) => [token.index, token.index + token[0].length]));
        const fontFor = (effects: TextEffects) => getEmbeddedFont(targetFontKey, effects.bold ? 'bold' : 'normal', effects.italic ? 'italic' : 'normal');
        let partIndex = 0;
        formattedTokens = [];
        for (const token of tokens) {
          const kind = /[\r\n]/u.test(token[0]) ? 'newline' : /^\s/u.test(token[0]) ? 'space' : 'word';
          const runs: PdfTextRun[] = [];
          for (; partIndex < parts.length && parts[partIndex].start < token.index + token[0].length; partIndex++) {
            if (kind === 'newline') continue;
            const part = parts[partIndex];
            const safe = makeSafeTextForFont(part.text, await fontFor(part.effects), fallbackFont);
            runs.push({ ...safe, underline: part.effects.underline, strikethrough: part.effects.strikethrough });
          }
          formattedTokens.push({ kind, runs });
        }
      }
      const wrap = () => formattedTokens ? wrapFormattedLines(formattedTokens, fontSize, boxW)
        : wrapTextLines(safeText, useFont, fontSize, boxW).map((text): PdfTextRun[] => text
          ? [{ text, useFont, underline: !!block.underline, strikethrough: !!block.strikethrough }] : []);
      let lines = wrap();
      let lineHeight = fontSize * 1.18;

      // Fit both vertically inside boxH and horizontally inside boxW
      let guard = 0;
      while (lines.length * lineHeight > boxH * 1.02 && fontSize > 5.5 && guard < 14) {
        fontSize *= 0.88;
        lineHeight = fontSize * 1.16;
        lines = wrap();
        guard++;
      }

      const textColor = hexToRgb(block.colorHex, { r: 0.1, g: 0.1, b: 0.1 });
      const opacity = 1;

      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        if (!line.length) continue;
        const yPos = boxTopY - fontSize * 0.92 - li * lineHeight;
        if (yPos < 4 || yPos < boxTopY - boxH - 2) break;

        const lineWidthAt = (size: number) => line.reduce((width, run) => width + measureWidthSafe(run.useFont, run.text, size), 0);
        let lineWidth = lineWidthAt(fontSize);
        let drawSize = fontSize;
        // Shrink single overflowing line slightly if needed so it never leaves right edge
        if (lineWidth > boxW && lineWidth > 0) {
          drawSize = Math.max(5.0, fontSize * (boxW / lineWidth) * 0.98);
          lineWidth = lineWidthAt(drawSize);
        }

        let drawX = boxX;
        if (block.alignment === 'center') {
          drawX = boxX + Math.max(0, (boxW - lineWidth) / 2);
        } else if (block.alignment === 'right') {
          drawX = boxX + Math.max(0, boxW - lineWidth);
        }

        for (const run of line) {
          const width = measureWidthSafe(run.useFont, run.text, drawSize);
          pdfPage.drawText(run.text, { x: drawX, y: yPos, size: drawSize, font: run.useFont, color: textColor, opacity });
          for (const offset of [run.underline ? -0.12 : null, run.strikethrough ? 0.3 : null]) {
            if (offset === null) continue;
            const y = yPos + offset * drawSize;
            pdfPage.drawLine({
              start: { x: drawX, y }, end: { x: drawX + width, y },
              thickness: Math.max(0.4, drawSize / 18), color: textColor,
            });
          }
          drawX += width;
        }
      }
    }
  }

  return await outDoc.save({ useObjectStreams: true });
}
