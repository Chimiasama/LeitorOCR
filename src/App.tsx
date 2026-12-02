import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  Sparkles,
  Upload,
} from 'lucide-react';
import { FONT_CATALOG, FONT_MAP, resolveFontKey } from './lib/fontCatalog';
import { openLargePdfStream, renderPdfPageForOcr, type StreamedPdfHandle } from './lib/pdfStreamReader';
import { buildFaithfulPdf } from './lib/pdfReconstructor';
import { generateSampleScannedPdf } from './lib/sampleScannedPdf';
import { PageInspector, type NormalizedBox } from './components/PageInspector';
import { FontCatalogView } from './components/FontCatalogView';
import { PythonPipelineView } from './components/PythonPipelineView';
import type {
  ExportMode,
  FontKey,
  IllustrationRegion,
  LanguageMode,
  PageOcrResult,
  PdfDocumentMeta,
  PrecisionMode,
  TextBlock,
} from './types/ocr';

type ActiveSection = 'studio' | 'fonts' | 'python' | 'export';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

const MAX_CACHED_PREVIEWS = 18;

export default function App() {
  const [activeSection, setActiveSection] = useState<ActiveSection>('studio');
  const [docMeta, setDocMeta] = useState<PdfDocumentMeta | null>(null);
  const [pages, setPages] = useState<PageOcrResult[]>([]);
  const [selectedPageNum, setSelectedPageNum] = useState<number>(1);
  const [isOpeningPdf, setIsOpeningPdf] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  // OCR settings
  const [languageMode, setLanguageMode] = useState<LanguageMode>('auto');
  const [fontHint, setFontHint] = useState<FontKey | 'auto'>('auto');
  const [globalFontOverride, setGlobalFontOverride] = useState<FontKey | 'auto'>('auto');
  const [precisionMode, setPrecisionMode] = useState<PrecisionMode>('fast');
  const [targetDpi, setTargetDpi] = useState<number>(200);
  const [concurrency, setConcurrency] = useState<number>(2);
  const [rangeStart, setRangeStart] = useState<number>(1);
  const [rangeEnd, setRangeEnd] = useState<number>(1);

  // Processing queue state
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);

  // Export state
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ current: number; total: number } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExportedFile, setLastExportedFile] = useState<{
    url: string;
    filename: string;
    sizeBytes: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfHandleRef = useRef<StreamedPdfHandle | null>(null);
  const pauseRequestedRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const previewOrderRef = useRef<number[]>([]);
  const lastExportUrlRef = useRef<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      pdfHandleRef.current?.cleanup();
      if (lastExportUrlRef.current) {
        URL.revokeObjectURL(lastExportUrlRef.current);
      }
    };
  }, []);

  const loadPdfFile = useCallback(async (file: File) => {
    setOpenError(null);
    setQueueError(null);
    setExportError(null);
    setIsOpeningPdf(true);
    pauseRequestedRef.current = true;
    setIsRunning(false);
    setIsPaused(false);

    try {
      pdfHandleRef.current?.cleanup();
      pdfHandleRef.current = null;
      previewOrderRef.current = [];

      const handle = await openLargePdfStream(file);
      pdfHandleRef.current = handle;

      const meta: PdfDocumentMeta = {
        fileName: file.name,
        fileSizeBytes: file.size,
        totalPages: handle.totalPages,
      };

      const initialPages: PageOcrResult[] = [];
      // Render page 1 immediately for instant visual feedback
      const firstRender = await renderPdfPageForOcr(handle.pdfDoc, 1, 180);
      previewOrderRef.current.push(1);

      for (let p = 1; p <= handle.totalPages; p++) {
        initialPages.push({
          pageNumber: p,
          widthPt: firstRender.widthPt,
          heightPt: firstRender.heightPt,
          detectedLanguage: 'auto',
          dominantFontFamily: 'eb-garamond',
          paperTintHex: '#FCFBF7',
          illustrations: [],
          textBlocks: [],
          previewImageUrl: p === 1 ? firstRender.dataUrl : undefined,
          status: 'pending',
        });
      }

      if (!isMountedRef.current) return;
      setDocMeta(meta);
      setPages(initialPages);
      setSelectedPageNum(1);
      setRangeStart(1);
      setRangeEnd(handle.totalPages);
      setActiveSection('studio');
    } catch (err: unknown) {
      setOpenError(
        err instanceof Error
          ? `Não foi possível abrir o arquivo PDF: ${err.message}`
          : 'Não foi possível abrir o arquivo PDF.',
      );
    } finally {
      if (isMountedRef.current) setIsOpeningPdf(false);
    }
  }, []);

  const handleLoadSample = useCallback(async () => {
    setIsOpeningPdf(true);
    try {
      const sampleFile = await generateSampleScannedPdf();
      await loadPdfFile(sampleFile);
    } catch (err: unknown) {
      setOpenError(err instanceof Error ? err.message : 'Erro ao gerar amostra digitalizada.');
      setIsOpeningPdf(false);
    }
  }, [loadPdfFile]);

  // Lazy-render preview image if user selects a page whose bitmap isn't cached yet
  useEffect(() => {
    const handle = pdfHandleRef.current;
    if (!handle || !docMeta) return;
    const current = pages.find((p) => p.pageNumber === selectedPageNum);
    if (!current || current.previewImageUrl) return;

    let cancelled = false;
    renderPdfPageForOcr(handle.pdfDoc, selectedPageNum, 180)
      .then((rendered) => {
        if (cancelled || !isMountedRef.current) return;
        setPages((prev) =>
          prev.map((p) =>
            p.pageNumber === selectedPageNum
              ? {
                  ...p,
                  widthPt: rendered.widthPt,
                  heightPt: rendered.heightPt,
                  previewImageUrl: rendered.dataUrl,
                }
              : p,
          ),
        );
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [selectedPageNum, docMeta, pages]);

  const cachePreviewBounded = useCallback((pageNum: number, dataUrl: string) => {
    const order = previewOrderRef.current.filter((n) => n !== pageNum);
    order.push(pageNum);
    const evicted: number[] = [];
    while (order.length > MAX_CACHED_PREVIEWS) {
      const oldest = order.shift();
      if (oldest !== undefined) evicted.push(oldest);
    }
    previewOrderRef.current = order;
    return { dataUrl, evicted };
  }, []);

  const processSinglePage = useCallback(
    async (
      pageNumber: number,
      options?: { heavy?: boolean },
    ): Promise<{ ok: boolean; fatalAuth?: boolean; transient?: boolean }> => {
      const handle = pdfHandleRef.current;
      if (!handle) return { ok: false };
      const useHeavy = Boolean(options?.heavy);

      setPages((prev) =>
        prev.map((p) =>
          p.pageNumber === pageNumber ? { ...p, status: 'processing', errorMessage: undefined } : p,
        ),
      );

      try {
        const rendered = await renderPdfPageForOcr(
          handle.pdfDoc,
          pageNumber,
          useHeavy ? 360 : targetDpi,
          useHeavy,
        );
        const { dataUrl, evicted } = cachePreviewBounded(pageNumber, rendered.dataUrl);

        setPages((prev) =>
          prev.map((p) => {
            if (p.pageNumber === pageNumber) {
              return {
                ...p,
                widthPt: rendered.widthPt,
                heightPt: rendered.heightPt,
                previewImageUrl: dataUrl,
              };
            }
            if (evicted.includes(p.pageNumber) && p.pageNumber !== selectedPageNum) {
              return { ...p, previewImageUrl: undefined };
            }
            return p;
          }),
        );

        // Skip API call completely on blank separator pages (unless user explicitly forced heavy mode)
        if (rendered.isBlank && !useHeavy) {
          if (!isMountedRef.current) return { ok: true };
          setPages((prev) =>
            prev.map((p) =>
              p.pageNumber === pageNumber
                ? {
                    ...p,
                    status: 'done',
                    detectedLanguage: 'blank',
                    dominantFontFamily: 'eb-garamond',
                    paperTintHex: '#FFFFFF',
                    illustrations: [],
                    textBlocks: [],
                  }
                : p,
            ),
          );
          return { ok: true };
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), useHeavy ? 62000 : 35000);

        let response: Response;
        try {
          response = await fetch('/api/ocr-page', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              imageBase64: rendered.base64,
              mimeType: rendered.mimeType,
              pageNumber,
              languageMode,
              fontHint,
              precisionMode: useHeavy ? 'heavy' : precisionMode,
              pageWidthPt: rendered.widthPt,
              pageHeightPt: rendered.heightPt,
            }),
          });
        } finally {
          clearTimeout(timeoutId);
        }

        const payload = await response.json();
        if (!response.ok) {
          const err = new Error(payload?.error || `Erro HTTP ${response.status}`) as Error & {
            status?: number;
          };
          err.status = response.status;
          throw err;
        }

        const illustrations = Array.isArray(payload.illustrations)
          ? payload.illustrations.map((ill: Record<string, unknown>, idx: number) => ({
              id: `ill-${pageNumber}-${idx}`,
              label: String(ill.label || `Ilustração ${idx + 1}`),
              kind: String(ill.kind || 'drawing'),
              ymin: Number(ill.ymin ?? 0),
              xmin: Number(ill.xmin ?? 0),
              ymax: Number(ill.ymax ?? 100),
              xmax: Number(ill.xmax ?? 100),
            }))
          : [];

        const textBlocks: TextBlock[] = Array.isArray(payload.textBlocks)
          ? payload.textBlocks.map((blk: Record<string, unknown>, idx: number) => ({
              id: `blk-${pageNumber}-${idx}`,
              text: String(blk.text || ''),
              role: String(blk.role || 'body'),
              fontKey: resolveFontKey(String(blk.fontKey || payload.dominantFontFamily || 'eb-garamond')),
              fontWeight: blk.fontWeight === 'bold' ? 'bold' : 'normal',
              fontStyle: blk.fontStyle === 'italic' ? 'italic' : 'normal',
              alignment:
                blk.alignment === 'center' || blk.alignment === 'right' || blk.alignment === 'justify'
                  ? blk.alignment
                  : 'left',
              fontSizePt: Number(blk.fontSizePt || 11),
              colorHex: String(blk.colorHex || '#1A1817'),
              ymin: Number(blk.ymin ?? 0),
              xmin: Number(blk.xmin ?? 0),
              ymax: Number(blk.ymax ?? 100),
              xmax: Number(blk.xmax ?? 100),
              confidence: Number(blk.confidence ?? 95),
            }))
          : [];

        if (!isMountedRef.current) return { ok: true };
        setPages((prev) =>
          prev.map((p) =>
            p.pageNumber === pageNumber
              ? {
                  ...p,
                  status: 'done',
                  detectedLanguage: String(payload.detectedLanguage || 'pt-BR'),
                  dominantFontFamily: resolveFontKey(String(payload.dominantFontFamily || 'eb-garamond')),
                  paperTintHex: String(payload.paperTintHex || '#FCFBF7'),
                  illustrations,
                  textBlocks,
                }
              : p,
          ),
        );
        return { ok: true };
      } catch (err: unknown) {
        const status = (err as { status?: number })?.status;
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        const message = isAbort
          ? 'Tempo limite excedido (35s). Tente novamente ou use o modo Rápido.'
          : err instanceof Error
            ? err.message
            : 'Erro desconhecido no OCR.';
        if (!isMountedRef.current) return { ok: false };
        setPages((prev) =>
          prev.map((p) =>
            p.pageNumber === pageNumber ? { ...p, status: 'error', errorMessage: message } : p,
          ),
        );
        setQueueError(message);
        return {
          ok: false,
          fatalAuth: status === 403,
          transient: status === 503 || status === 429 || isAbort,
        };
      }
    },
    [cachePreviewBounded, fontHint, languageMode, precisionMode, selectedPageNum, targetDpi],
  );

  const runPageQueue = useCallback(
    async (pageNumbers: number[]) => {
      if (!docMeta || isRunning || pageNumbers.length === 0) return;

      pauseRequestedRef.current = false;
      setIsPaused(false);
      setIsRunning(true);
      setQueueError(null);

      let cursor = 0;
      const workerCount = Math.max(1, Math.min(concurrency, pageNumbers.length));

      const worker = async () => {
        while (cursor < pageNumbers.length) {
          if (pauseRequestedRef.current || !isMountedRef.current) return;
          const pageNum = pageNumbers[cursor++];
          setSelectedPageNum(pageNum);

          let outcome = await processSinglePage(pageNum);
          if (outcome.fatalAuth) {
            pauseRequestedRef.current = true;
            return;
          }
          // One automatic client-side retry after gentle cooldown if transient 503/timeout occurred
          if (!outcome.ok && outcome.transient && !pauseRequestedRef.current && isMountedRef.current) {
            await new Promise((r) => setTimeout(r, 1400));
            if (!pauseRequestedRef.current && isMountedRef.current) {
              outcome = await processSinglePage(pageNum);
              if (outcome.fatalAuth) {
                pauseRequestedRef.current = true;
                return;
              }
            }
          }
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (isMountedRef.current) {
        setIsRunning(false);
        if (pauseRequestedRef.current) {
          setIsPaused(true);
        }
      }
    },
    [concurrency, docMeta, isRunning, processSinglePage],
  );

  const handleStartOcr = useCallback(async () => {
    if (!docMeta) return;
    const start = Math.max(1, Math.min(rangeStart, docMeta.totalPages));
    const end = Math.max(start, Math.min(rangeEnd, docMeta.totalPages));
    const list: number[] = [];
    for (let p = start; p <= end; p++) {
      list.push(p);
    }
    await runPageQueue(list);
  }, [docMeta, rangeEnd, rangeStart, runPageQueue]);

  const handleRetryErrors = useCallback(async () => {
    const errorPageNumbers = pages.filter((p) => p.status === 'error').map((p) => p.pageNumber);
    await runPageQueue(errorPageNumbers);
  }, [pages, runPageQueue]);

  const handlePauseOcr = () => {
    pauseRequestedRef.current = true;
    setIsPaused(true);
    setIsRunning(false);
  };

  const handleUpdateTextBlock = (pageNumber: number, blockId: string, patch: Partial<TextBlock>) => {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              textBlocks: p.textBlocks.map((b) => (b.id === blockId ? { ...b, ...patch } : b)),
            }
          : p,
      ),
    );
  };

  const handleAddTextBlock = (pageNumber: number, block: TextBlock) => {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              status: p.status === 'error' ? 'done' : p.status,
              textBlocks: [...p.textBlocks, block],
            }
          : p,
      ),
    );
  };

  const handleDeleteTextBlock = (pageNumber: number, blockId: string) => {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              textBlocks: p.textBlocks.filter((b) => b.id !== blockId),
            }
          : p,
      ),
    );
  };

  const handleReplacePageBlocks = (pageNumber: number, nextBlocks: TextBlock[]) => {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              status: 'done',
              textBlocks: nextBlocks,
            }
          : p,
      ),
    );
  };

  const handleAddIllustration = (pageNumber: number, ill: IllustrationRegion) => {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              status: p.status === 'error' ? 'done' : p.status,
              illustrations: [...p.illustrations, ill],
            }
          : p,
      ),
    );
  };

  const handleDeleteIllustration = (pageNumber: number, illId: string) => {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              illustrations: p.illustrations.filter((i) => i.id !== illId),
            }
          : p,
      ),
    );
  };

  const handleOcrCropRegion = useCallback(
    async (pageNumber: number, box: NormalizedBox) => {
      const targetPage = pages.find((p) => p.pageNumber === pageNumber);
      if (!targetPage?.previewImageUrl) return;

      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Falha ao carregar imagem da página.'));
        img.src = targetPage.previewImageUrl!;
      });

      const sx = Math.max(0, Math.floor((box.xmin / 1000) * img.naturalWidth));
      const sy = Math.max(0, Math.floor((box.ymin / 1000) * img.naturalHeight));
      const sw = Math.max(8, Math.ceil(((box.xmax - box.xmin) / 1000) * img.naturalWidth));
      const sh = Math.max(8, Math.ceil(((box.ymax - box.ymin) / 1000) * img.naturalHeight));

      const upscale = sw < 500 ? 2 : 1;
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = sw * upscale;
      cropCanvas.height = sh * upscale;
      const ctx = cropCanvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);

      const dataUrl = cropCanvas.toDataURL('image/jpeg', 0.92);
      const cropBase64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
      cropCanvas.width = 0;
      cropCanvas.height = 0;

      const cropHeightPt = ((box.ymax - box.ymin) / 1000) * (targetPage.heightPt || 842);

      const resp = await fetch('/api/ocr-crop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: cropBase64,
          mimeType: 'image/jpeg',
          languageMode,
          fontHint,
          cropHeightPt,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setQueueError(data?.error || 'Erro ao ler o trecho selecionado.');
        return;
      }

      if (data.isIllustration && !String(data.text || '').trim()) {
        handleAddIllustration(pageNumber, {
          id: `ill-crop-${Date.now()}`,
          label: 'Ilustração selecionada',
          kind: 'drawing',
          ...box,
        });
        return;
      }

      const textVal = String(data.text || '').trim();
      if (!textVal) return;

      handleAddTextBlock(pageNumber, {
        id: `blk-crop-${Date.now()}`,
        text: textVal,
        role: 'body',
        fontKey: resolveFontKey(String(data.fontKey || targetPage.dominantFontFamily)),
        fontWeight: data.fontWeight === 'bold' ? 'bold' : 'normal',
        fontStyle: data.fontStyle === 'italic' ? 'italic' : 'normal',
        alignment:
          data.alignment === 'center' || data.alignment === 'right' || data.alignment === 'justify'
            ? data.alignment
            : 'left',
        fontSizePt: Number(data.fontSizePt || 11),
        colorHex: String(data.colorHex || '#1A1817'),
        ...box,
        confidence: 99,
      });
    },
    [fontHint, languageMode, pages],
  );

  const triggerDownload = (blob: Blob, filename: string) => {
    if (lastExportUrlRef.current) {
      URL.revokeObjectURL(lastExportUrlRef.current);
    }
    const url = URL.createObjectURL(blob);
    lastExportUrlRef.current = url;
    setLastExportedFile({ url, filename, sizeBytes: blob.size });

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleExportPdf = async (mode: ExportMode) => {
    const handle = pdfHandleRef.current;
    if (!handle || !docMeta) return;
    setExportError(null);
    setIsExporting(true);
    const exportTotal = pages.filter((p) => p.status === 'done' || p.status === 'error').length;
    setExportProgress({ current: 0, total: exportTotal });

    try {
      const pdfBytes = await buildFaithfulPdf({
        pdfProxy: handle.pdfDoc,
        pages,
        mode,
        globalFontOverride,
        onProgress: (current, total) => setExportProgress({ current, total }),
      });

      const safeBytes = new Uint8Array(pdfBytes);
      const blob = new Blob([safeBytes], { type: 'application/pdf' });
      const baseName = docMeta.fileName.replace(/\.pdf$/i, '');
      const suffix = mode === 'reconstructed' ? '_reconstruido_ocr.pdf' : '_pesquisavel_ocr.pdf';
      triggerDownload(blob, `${baseName}${suffix}`);
    } catch (err: unknown) {
      setExportError(err instanceof Error ? err.message : 'Erro ao gerar arquivo PDF final.');
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

  const handleExportTxt = () => {
    if (!docMeta) return;
    const completed = pages.filter((p) => p.status === 'done');
    const content = completed
      .map(
        (p) =>
          `=== Página ${p.pageNumber} ===\n\n${p.textBlocks.map((b) => b.text).join('\n\n')}`,
      )
      .join('\n\n\n');

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, `${docMeta.fileName.replace(/\.pdf$/i, '')}_texto_extraido.txt`);
  };

  const completedPagesCount = pages.filter((p) => p.status === 'done').length;
  const exportablePagesCount = pages.filter((p) => p.status === 'done' || p.status === 'error').length;
  const activePage = pages.find((p) => p.pageNumber === selectedPageNum) ?? null;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadPdfFile(f);
          e.target.value = '';
        }}
      />

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="h-14 px-6 bg-white border-b border-slate-200 flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="#studio"
          onClick={(e) => {
            e.preventDefault();
            setActiveSection('studio');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          FolioOCR Studio
        </a>

        {/* Zone 2: 4 Single-line Navigation Links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={() => setActiveSection('studio')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'studio'
                ? 'border-blue-700 text-slate-900'
                : 'border-transparent hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Estúdio OCR
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('fonts')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'fonts'
                ? 'border-blue-700 text-slate-900'
                : 'border-transparent hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Catálogo Tipográfico
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('python')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'python'
                ? 'border-blue-700 text-slate-900'
                : 'border-transparent hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Script Python
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('export')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeSection === 'export'
                ? 'border-blue-700 text-slate-900'
                : 'border-transparent hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            Exportação
          </button>
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Abrir PDF
          </button>
        </div>
      </header>

      {/* Mobile Navigation Strip */}
      <div className="md:hidden px-4 py-2 bg-white border-b border-slate-200 flex items-center gap-4 overflow-x-auto text-xs font-medium">
        {(
          [
            ['studio', 'Estúdio OCR'],
            ['fonts', 'Catálogo Tipográfico'],
            ['python', 'Script Python'],
            ['export', 'Exportação'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveSection(key)}
            className={`py-1 whitespace-nowrap shrink-0 ${
              activeSection === key ? 'text-blue-700 font-semibold' : 'text-slate-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Section Views */}
      {activeSection === 'fonts' && (
        <main className="flex-1 overflow-y-auto">
          <FontCatalogView
            selectedGlobalFont={globalFontOverride}
            onSelectGlobalFont={(font) => {
              setGlobalFontOverride(font);
              setFontHint(font);
            }}
          />
        </main>
      )}

      {activeSection === 'python' && (
        <main className="flex-1 overflow-y-auto">
          <PythonPipelineView />
        </main>
      )}

      {activeSection === 'export' && (
        <main className="flex-1 overflow-y-auto">
          <div className="max-w-[960px] mx-auto px-6 py-10 space-y-6">
            <div className="border-b border-slate-200 pb-5 space-y-1.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Exportação de PDF Reconstruído e Texto
              </h1>
              <p className="text-sm text-slate-600">
                {docMeta
                  ? `${docMeta.fileName} · ${exportablePagesCount} de ${docMeta.totalPages} páginas prontas para exportação (páginas de imagem preservadas integralmente).`
                  : 'Carregue e processe um PDF no Estúdio OCR para habilitar a geração do documento final.'}
              </p>
            </div>

            {exportError && (
              <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{exportError}</span>
              </div>
            )}

            {lastExportedFile && (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-emerald-900">
                  <span className="font-semibold">Arquivo gerado:</span> {lastExportedFile.filename} ({formatBytes(lastExportedFile.sizeBytes)})
                </div>
                <a
                  href={lastExportedFile.url}
                  download={lastExportedFile.filename}
                  className="min-h-[40px] px-4 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  Baixar Arquivo Agora
                </a>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5">
                <div className="space-y-2">
                  <h2 className="text-base font-semibold text-slate-900">
                    PDF Reconstruído Fiel (Texto Vetorial + Desenhos)
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Substitui toda a mancha de texto digitalizada por tipografia vetorial nítida (fontes góticas, serifadas, caligráficas ou sem serifa embarcadas) enquanto recorta e preserva em alta resolução todos os desenhos, gravuras e diagramas originais.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={exportablePagesCount === 0 || isExporting}
                  onClick={() => void handleExportPdf('reconstructed')}
                  className="w-full min-h-[44px] py-2.5 px-4 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2"
                >
                  {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  Baixar PDF Reconstruído ({exportablePagesCount} págs.)
                </button>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5">
                <div className="space-y-2">
                  <h2 className="text-base font-semibold text-slate-900">
                    PDF Pesquisável (Scan Original + Camada OCR)
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Mantém 100% da aparência visual exata da digitalização original e adiciona uma camada de texto vetorial invisível posicionada milimetricamente sobre cada parágrafo, tornando o livro inteiro selecionável e pesquisável.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={exportablePagesCount === 0 || isExporting}
                  onClick={() => void handleExportPdf('searchable-overlay')}
                  className="w-full min-h-[44px] py-2.5 px-4 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2"
                >
                  {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  Baixar PDF Pesquisável ({exportablePagesCount} págs.)
                </button>
              </div>
            </div>

            {isExporting && exportProgress && (
              <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between text-xs text-slate-700">
                <span>Montando páginas vetoriais e embutindo fontes tipográficas...</span>
                <span className="font-mono tabular-nums font-semibold">
                  {exportProgress.current} / {exportProgress.total}
                </span>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-xl p-5 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Exportar Texto Integral (.txt)</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Texto extraído de todas as páginas concluídas, ordenado página por página.
                </p>
              </div>
              <button
                type="button"
                disabled={completedPagesCount === 0}
                onClick={handleExportTxt}
                className="min-h-[44px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-45 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5" />
                Baixar .txt
              </button>
            </div>
          </div>
        </main>
      )}

      {activeSection === 'studio' && (
        <main className="flex-1 flex flex-col lg:flex-row min-h-0">
          {/* Left Workspace Sidebar (280px) */}
          <aside className="w-full lg:w-[290px] bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col shrink-0 lg:max-h-[calc(100vh-3.5rem)]">
            <div className="p-4 border-b border-slate-200 space-y-4">
              {docMeta ? (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-900 truncate" title={docMeta.fileName}>
                    {docMeta.fileName}
                  </p>
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    {formatBytes(docMeta.fileSizeBytes)} · {docMeta.totalPages} págs. · {completedPagesCount} OCR
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-900">Nenhum PDF carregado</p>
                  <p className="text-xs text-slate-500">
                    Leitura direta por blocos (suporta 200–300+ MB)
                  </p>
                </div>
              )}

              {/* Language Mode */}
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-slate-700 block">Idioma do Documento</span>
                <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      ['auto', 'PT + EN'],
                      ['pt-BR', 'PT-BR'],
                      ['en', 'EN'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setLanguageMode(val)}
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        languageMode === val
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Font Hint / Profile */}
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Perfil Tipográfico</span>
                <select
                  value={fontHint}
                  onChange={(e) => setFontHint(e.target.value as FontKey | 'auto')}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                >
                  <option value="auto">Automático (Detectar por bloco)</option>
                  {FONT_CATALOG.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>

              {/* Motor / Velocidade, Resolução & Paralelismo */}
              <div className="space-y-2.5">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Modo do Motor OCR</span>
                  <select
                    value={precisionMode}
                    onChange={(e) => setPrecisionMode(e.target.value as PrecisionMode)}
                    className="w-full h-9 px-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                  >
                    <option value="fast">Rápido e Estável (Flash Lite + Fallback)</option>
                    <option value="balanced">Equilibrado (Gótica / Serifa)</option>
                    <option value="maximum">Ortografia Máxima (Revisão Extra)</option>
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">Resolução</span>
                    <select
                      value={targetDpi}
                      onChange={(e) => setTargetDpi(Number(e.target.value))}
                      className="w-full h-9 px-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-mono tabular-nums"
                    >
                      <option value={180}>180 DPI</option>
                      <option value={200}>200 DPI</option>
                      <option value={250}>250 DPI</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">Páginas/vez</span>
                    <select
                      value={concurrency}
                      onChange={(e) => setConcurrency(Number(e.target.value))}
                      className="w-full h-9 px-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-mono tabular-nums"
                    >
                      <option value={1}>1 (Conservador)</option>
                      <option value={2}>2 (Rápido)</option>
                      <option value={3}>3 (Lote Ágil)</option>
                    </select>
                  </label>
                </div>
              </div>

              {/* Page Range & Action */}
              {docMeta && (
                <div className="space-y-3 pt-1">
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Da página</span>
                      <input
                        type="number"
                        min={1}
                        max={docMeta.totalPages}
                        value={rangeStart}
                        onChange={(e) => setRangeStart(Math.max(1, Number(e.target.value) || 1))}
                        className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg font-mono tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Até página</span>
                      <input
                        type="number"
                        min={1}
                        max={docMeta.totalPages}
                        value={rangeEnd}
                        onChange={(e) =>
                          setRangeEnd(Math.min(docMeta.totalPages, Math.max(1, Number(e.target.value) || 1)))
                        }
                        className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg font-mono tabular-nums"
                      />
                    </label>
                  </div>

                  {!isRunning ? (
                    <button
                      type="button"
                      onClick={() => void handleStartOcr()}
                      className="w-full h-10 px-4 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors inline-flex items-center justify-center gap-2"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {isPaused ? 'Retomar OCR' : 'Executar OCR no Intervalo'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handlePauseOcr}
                      className="w-full h-10 px-4 text-xs font-medium text-slate-900 bg-amber-100 border border-amber-300 rounded-lg hover:bg-amber-200 transition-colors inline-flex items-center justify-center gap-2"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      Pausar Fila
                    </button>
                  )}

                  {exportablePagesCount > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={() => void handleExportPdf('reconstructed')}
                          className="min-h-[40px] px-2.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                          title="PDF com texto vetorial e desenhos originais recortados"
                        >
                          {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                          PDF Fiel
                        </button>
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={() => void handleExportPdf('searchable-overlay')}
                          className="min-h-[40px] px-2.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                          title="PDF com scan original e camada de texto pesquisável"
                        >
                          {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                          Pesquisável
                        </button>
                      </div>

                      {isExporting && exportProgress && (
                        <p className="text-xs text-blue-800 font-mono tabular-nums">
                          Gerando PDF: {exportProgress.current}/{exportProgress.total} págs.
                        </p>
                      )}

                      {exportError && (
                        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{exportError}</span>
                        </div>
                      )}

                      {lastExportedFile && !isExporting && (
                        <a
                          href={lastExportedFile.url}
                          download={lastExportedFile.filename}
                          className="w-full min-h-[40px] px-3 py-2 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 flex items-center justify-between gap-2"
                        >
                          <span className="truncate">Baixar {lastExportedFile.filename}</span>
                          <Download className="w-3.5 h-3.5 shrink-0" />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              )}

              {pages.some((p) => p.status === 'error') && !isRunning && (
                <button
                  type="button"
                  onClick={() => void handleRetryErrors()}
                  className="w-full min-h-[40px] px-3 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 transition-colors"
                >
                  Reprocessar Páginas com Erro ({pages.filter((p) => p.status === 'error').length})
                </button>
              )}

              {queueError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{queueError}</span>
                </div>
              )}
            </div>

            {/* Compact Page Queue Table */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {pages.map((p) => {
                const isSelected = p.pageNumber === selectedPageNum;
                return (
                  <button
                    key={p.pageNumber}
                    type="button"
                    onClick={() => setSelectedPageNum(p.pageNumber)}
                    className={`w-full px-4 h-10 flex items-center justify-between text-xs text-left transition-colors ${
                      isSelected ? 'bg-blue-50/70 text-blue-900 font-medium' : 'hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <span className="font-mono tabular-nums">
                      Pág. {String(p.pageNumber).padStart(3, '0')}
                    </span>
                    <span className="truncate max-w-[130px] text-slate-500">
                      {p.status === 'done'
                        ? FONT_MAP[resolveFontKey(p.dominantFontFamily)].label.split(' ')[0]
                        : p.status === 'processing'
                          ? 'Lendo...'
                          : p.status === 'error'
                            ? 'Erro'
                            : 'Na fila'}
                    </span>
                    <span className="shrink-0">
                      {p.status === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                      {p.status === 'processing' && <Loader2 className="w-3.5 h-3.5 text-blue-700 animate-spin" />}
                      {p.status === 'error' && <AlertCircle className="w-3.5 h-3.5 text-red-600" />}
                      {p.status === 'pending' && <span className="text-[11px] text-slate-400 font-mono">—</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Main Inspection Viewport */}
          <section className="flex-1 min-w-0 flex flex-col bg-slate-50">
            {openError && (
              <div className="m-6 p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 flex items-center gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{openError}</span>
              </div>
            )}

            {isOpeningPdf ? (
              <div className="flex-1 flex flex-col items-center justify-center p-12 gap-3 text-center">
                <Loader2 className="w-7 h-7 text-blue-700 animate-spin" />
                <p className="text-sm font-medium text-slate-800">
                  Mapeando estrutura do PDF via streaming por blocos...
                </p>
              </div>
            ) : !docMeta || !activePage ? (
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files?.[0];
                  if (file && file.type === 'application/pdf') {
                    void loadPdfFile(file);
                  }
                }}
                className="flex-1 flex items-center justify-center p-8"
              >
                <div className="max-w-2xl w-full bg-white border border-slate-200 rounded-xl p-10 text-center space-y-6">
                  <div className="w-12 h-12 rounded-xl bg-slate-100 border border-slate-200 mx-auto flex items-center justify-center text-slate-700">
                    <BookOpen className="w-6 h-6" />
                  </div>

                  <div className="space-y-2">
                    <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                      OCR Editorial de Alta Precisão Sem Limite de Tamanho
                    </h1>
                    <p className="text-sm text-slate-600 leading-relaxed max-w-xl mx-auto">
                      Arraste PDFs digitalizados de 200 a 300+ MB. O leitor processa página por página em blocos sob demanda, preserva desenhos e gravuras originais, reconhece 13 famílias tipográficas (incluindo fontes góticas Fraktur) e devolve um PDF reconstruído fiel em Português e Inglês.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-5 py-2.5 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors inline-flex items-center gap-2"
                    >
                      <Upload className="w-4 h-4" />
                      Selecionar PDF Digitalizado
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLoadSample()}
                      className="px-5 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-2"
                    >
                      <Sparkles className="w-4 h-4 text-blue-700" />
                      Testar com Amostra Gótica + Gravura
                    </button>
                  </div>

                  <div className="pt-6 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-4 text-left text-xs text-slate-600">
                    <div className="space-y-1">
                      <p className="font-semibold text-slate-900">Zero Limite de 30 MB</p>
                      <p>Streaming via File.slice em blocos de 256 KB sem carregar o PDF inteiro na RAM.</p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-semibold text-slate-900">Desenhos Preservados</p>
                      <p>Gravuras, diagramas e ornamentos são recortados e mantidos na posição exata.</p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-semibold text-slate-900">13 Fontes + Script Python</p>
                      <p>De gótica Fraktur a serifa clássica, além de pipeline PyMuPDF + Tesseract pronto.</p>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <PageInspector
                page={activePage}
                globalFontOverride={globalFontOverride}
                onUpdateTextBlock={handleUpdateTextBlock}
                onAddTextBlock={handleAddTextBlock}
                onDeleteTextBlock={handleDeleteTextBlock}
                onReplacePageBlocks={handleReplacePageBlocks}
                onAddIllustration={handleAddIllustration}
                onDeleteIllustration={handleDeleteIllustration}
                onOcrCropRegion={handleOcrCropRegion}
                onReprocessPage={(pNum) => void processSinglePage(pNum)}
                onHeavyReprocessPage={(pNum) => void processSinglePage(pNum, { heavy: true })}
              />
            )}
          </section>
        </main>
      )}
    </div>
  );
}
