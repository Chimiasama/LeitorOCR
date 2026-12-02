import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

class BrowserFileRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private file: File;

  constructor(file: File, initialData: Uint8Array) {
    super(file.size, initialData, false, file.name);
    this.file = file;
  }

  override requestDataRange(begin: number, end: number): void {
    const safeBegin = Math.max(0, begin);
    const safeEnd = Math.min(this.file.size, end);
    this.file
      .slice(safeBegin, safeEnd)
      .arrayBuffer()
      .then((buffer) => {
        this.onDataRange(safeBegin, new Uint8Array(buffer));
      })
      .catch(() => {
        this.onDataRange(safeBegin, null);
      });
  }
}

export interface StreamedPdfHandle {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  totalPages: number;
  cleanup: () => void;
}

/**
 * Opens arbitrarily large PDF files (200 MB - 1 GB+) without loading the full file into memory.
 * Uses PDFDataRangeTransport backed by File.slice() and falls back to Blob URL range streaming.
 */
export async function openLargePdfStream(file: File): Promise<StreamedPdfHandle> {
  const CHUNK_SIZE = 262144; // 256 KB
  const initialLength = Math.min(file.size, CHUNK_SIZE);
  const initialBuffer = await file.slice(0, initialLength).arrayBuffer();
  const initialData = new Uint8Array(initialBuffer);

  try {
    const transport = new BrowserFileRangeTransport(file, initialData);
    const loadingTask = pdfjsLib.getDocument({
      range: transport,
      rangeChunkSize: CHUNK_SIZE,
      disableAutoFetch: true,
      disableStream: true,
    });
    const pdfDoc = await loadingTask.promise;
    return {
      pdfDoc,
      totalPages: pdfDoc.numPages,
      cleanup: () => {
        pdfDoc.cleanup().catch(() => {});
        loadingTask.destroy().catch(() => {});
      },
    };
  } catch {
    // Fallback via Blob URL (browser serves slice ranges natively)
    const blobUrl = URL.createObjectURL(file);
    const loadingTask = pdfjsLib.getDocument({
      url: blobUrl,
      rangeChunkSize: CHUNK_SIZE,
      disableAutoFetch: true,
    });
    const pdfDoc = await loadingTask.promise;
    return {
      pdfDoc,
      totalPages: pdfDoc.numPages,
      cleanup: () => {
        pdfDoc.cleanup().catch(() => {});
        loadingTask.destroy().catch(() => {});
        URL.revokeObjectURL(blobUrl);
      },
    };
  }
}

export interface RenderedPageBitmap {
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg' | 'image/png';
  pixelWidth: number;
  pixelHeight: number;
  widthPt: number;
  heightPt: number;
  isBlank: boolean;
}

function detectBlankCanvas(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const sampleSize = 64;
  const imgData = ctx.getImageData(0, 0, width, height).data;
  const stepX = Math.max(1, Math.floor(width / sampleSize));
  const stepY = Math.max(1, Math.floor(height / sampleSize));
  let darkPixels = 0;
  let totalSamples = 0;

  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      const lum = (imgData[idx] + imgData[idx + 1] + imgData[idx + 2]) / 3;
      if (lum < 215) darkPixels++;
      totalSamples++;
    }
  }
  return totalSamples > 0 && darkPixels / totalSamples < 0.0015;
}

/**
 * Renders a single PDF page at balanced DPI (or high-res 380 DPI + contrast boost in heavy recovery mode)
 * and releases the canvas buffer immediately after encoding.
 */
export async function renderPdfPageForOcr(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  targetDpi = 200,
  heavyEnhance = false,
): Promise<RenderedPageBitmap> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const widthPt = baseViewport.width;
  const heightPt = baseViewport.height;

  const effectiveDpi = heavyEnhance ? Math.max(targetDpi, 360) : targetDpi;
  const desiredScale = effectiveDpi / 72;
  const capPx = heavyEnhance ? 3100 : targetDpi <= 220 ? 1850 : 2300;
  const maxDimension = Math.max(widthPt, heightPt) * desiredScale;
  const clampedScale = maxDimension > capPx ? capPx / Math.max(widthPt, heightPt) : desiredScale;

  const viewport = page.getViewport({ scale: clampedScale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) {
    page.cleanup();
    throw new Error('Falha ao inicializar contexto 2D para renderização da página.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    canvas,
    viewport,
  }).promise;

  // In heavy recovery mode, apply local contrast stretch so faint/aged ink becomes crisp for stubborn pages
  if (heavyEnhance) {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const v = d[i + c];
        const stretched = v < 40 ? 0 : v > 225 ? 255 : Math.round(((v - 40) / 185) * 255);
        d[i + c] = stretched;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const isBlank = detectBlankCanvas(ctx, canvas.width, canvas.height);
  const jpegQuality = heavyEnhance ? 0.94 : targetDpi <= 220 ? 0.84 : 0.89;
  const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
  const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');

  const result: RenderedPageBitmap = {
    dataUrl,
    base64,
    mimeType: 'image/jpeg',
    pixelWidth: canvas.width,
    pixelHeight: canvas.height,
    widthPt,
    heightPt,
    isBlank,
  };

  canvas.width = 0;
  canvas.height = 0;
  page.cleanup();

  return result;
}
