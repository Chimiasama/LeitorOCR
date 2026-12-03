import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  Image as ImageIcon,
  MoreHorizontal,
  RefreshCw,
  Zap,
  Pause,
  Play,
  Sparkles,
  Upload,
} from 'lucide-react';
import { FONT_CATALOG, resolveFontKey } from './lib/fontCatalog';
import { openLargePdfStream, renderPdfPageForOcr, type StreamedPdfHandle } from './lib/pdfStreamReader';
import { matchSavedBook, readProgress, readProgressPages, rememberBook, saveProgress } from './lib/ocrProgress';
import { backgroundAvailable, backgroundOcr, pageFromBackground, startBackgroundOcr, type BackgroundStatus } from './lib/backgroundOcr';
import { SavedBooks } from './components/SavedBooks';
import { recognizePage } from './lib/localOcr';
import { addSearchableLayer } from './lib/preservePdf';
import { shareExport, usesNativeExports } from './lib/saveExport';
import { buildFaithfulPdf } from './lib/pdfReconstructor';
import { generateSampleScannedPdf } from './lib/sampleScannedPdf';
import { mergeOcrRegion } from './lib/mergeOcrRegion';
import { PageInspector, type InspectorView } from './components/PageInspector';
import { FontCatalogView } from './components/FontCatalogView';
import { PythonPipelineView } from './components/PythonPipelineView';
import type {
  ExportMode,
  FontKey,
  IllustrationRegion,
  LanguageMode,
  NormalizedBox,
  OcrSelection,
  PageOcrResult,
  PdfDocumentMeta,
  PrecisionMode,
  TextBlock,
} from './types/ocr';

type ActiveSection = 'studio' | 'books' | 'fonts' | 'python' | 'export';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

const MAX_CACHED_PREVIEWS = 5;

export default function App() {
  const [activeSection, setActiveSection] = useState<ActiveSection>('studio');
  const [docMeta, setDocMeta] = useState<PdfDocumentMeta | null>(null);
  const [pages, setPages] = useState<PageOcrResult[]>([]);
  const [inspectorView, setInspectorView] = useState<InspectorView>('split');
  const [selectedPageNum, setSelectedPageNum] = useState<number>(1);
  const [isOpeningPdf, setIsOpeningPdf] = useState(false);
  const [progressNotice, setProgressNotice] = useState<string | null>(null);
  const currentDocument = useRef<string | null>(null);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [nativeJob, setNativeJob] = useState<{ job: BackgroundStatus; completed: number }>();
  const nativeCursor = useRef({ runId: '', offset: 0, elapsedMs: 0, timedPages: 0 });
  const [nativeTiming, setNativeTiming] = useState<{ documentId: string; copyMs?: number; pageMs?: number }>();
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  // OCR settings
  const [languageMode, setLanguageMode] = useState<LanguageMode>('auto');
  const [fontHint, setFontHint] = useState<FontKey | 'auto'>('auto');
  const [globalFontOverride, setGlobalFontOverride] = useState<FontKey | 'auto'>('auto');
  const [precisionMode, setPrecisionMode] = useState<PrecisionMode>('fast');
  const [targetDpi, setTargetDpi] = useState<number>(200);

  const [pageActions, setPageActions] = useState<number | null>(null);
  const [isReadingRegion, setIsReadingRegion] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const pageJumpRef = useRef<HTMLInputElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const [rangeStart, setRangeStart] = useState<number>(1);
  const [rangeEnd, setRangeEnd] = useState<number>(1);

  // Processing queue state
  const [preparingBackground, setPreparingBackground] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);

  // Export state
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ current: number; total: number } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExportedFile, setLastExportedFile] = useState<{
    url?: string;
    filename: string;
    sizeBytes: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sourceFileRef = useRef<File | null>(null);
  const pdfHandleRef = useRef<StreamedPdfHandle | null>(null);
  const pauseRequestedRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const previewOrderRef = useRef<number[]>([]);
  const checkpointRef = useRef(new Map<number, PageOcrResult>());
  const pendingQueueRef = useRef<number[]>([]);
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
    setProgressNotice(null);
    setQueueError(null);
    setExportError(null);
    setIsOpeningPdf(true);
    pauseRequestedRef.current = true;
    setIsRunning(false);
    setIsPaused(false);
    pendingQueueRef.current = [];

    try {
      pdfHandleRef.current?.cleanup();
      pdfHandleRef.current = null;
      previewOrderRef.current = [];

      const handle = await openLargePdfStream(file);
      pdfHandleRef.current = handle;
      sourceFileRef.current = file;

      const meta: PdfDocumentMeta = {
        fileName: file.name,
        fileSizeBytes: file.size,
        totalPages: handle.totalPages,
      };

      const fileId = JSON.stringify([file.name, file.size, file.lastModified, handle.pdfDoc.fingerprints]);
      const id = await matchSavedBook(fileId).catch(() => fileId);
      const restored = await readProgress(id).catch(() => null);
      if (restored) {
        await rememberBook({ ...meta, id, reviewed: false }, true).catch(() => {
          setProgressNotice('Não foi possível registrar o livro na biblioteca.');
        });
      }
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
          status: 'pending',
          ...restored?.get(p),
          previewImageUrl: p === 1 ? firstRender.dataUrl : undefined,
        });
      }

      if (!isMountedRef.current) return;
      setDocMeta(meta);
      currentDocument.current = id;
      setDocumentId(id);
      checkpointRef.current = restored ?? new Map();
      if (!restored) setProgressNotice('O armazenamento local está indisponível. Exporte seu trabalho antes de fechar.');
      else if (restored.size) setProgressNotice(`Revisão restaurada de ${restored.size} páginas neste dispositivo.`);
      setPages(initialPages);
      setSelectedPageNum(1);
      setInspectorView('split');
      setOnlyErrors(false);
      setPageActions(null);
      setLastExportedFile(null);
      if (lastExportUrlRef.current) URL.revokeObjectURL(lastExportUrlRef.current);
      lastExportUrlRef.current = null;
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

  useEffect(() => {
    if (!documentId) return;
    const saved = checkpointRef.current;
    const changed = pages.filter((page) => {
      if (page.status !== 'done' && page.status !== 'error' && page.status !== 'image') return false;
      const previous = saved.get(page.pageNumber);
      return !previous || previous.status !== page.status || previous.textBlocks !== page.textBlocks ||
        previous.illustrations !== page.illustrations || previous.errorMessage !== page.errorMessage;
    });
    if (!changed.length) return;
    for (const page of changed) saved.set(page.pageNumber, { ...page, previewImageUrl: undefined });
    void saveProgress(documentId, changed).then(() => setLibraryRevision((value) => value + 1)).catch(() => {
      if (checkpointRef.current === saved) {
        setProgressNotice('Falha ao guardar a revisão. Exporte seu trabalho antes de fechar.');
      }
    });
  }, [documentId, pages]);

  useEffect(() => {
    if (!backgroundAvailable) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      let delay = 1200;
      try {
        let job = await backgroundOcr.status({ after: nativeCursor.current.offset });
        if (!active) return;
        if (!job.documentId) {
          nativeCursor.current = { runId: '', offset: 0, elapsedMs: 0, timedPages: 0 };
          setNativeJob(undefined);
          return;
        }
        if (job.runId !== nativeCursor.current.runId) {
          const hadOffset = nativeCursor.current.offset > 0;
          nativeCursor.current = { runId: job.runId, offset: 0, elapsedMs: 0, timedPages: 0 };
          if (hadOffset) job = await backgroundOcr.status({ after: 0 });
        }
        const id = job.documentId;
        if (!active || !id) return;
        if (job.results.length) {
          const stored = await readProgressPages(id, job.results.map((page) => page.pageNumber));
          const imported = job.results.filter((page) => stored.get(page.pageNumber)?.nativeRunId !== job.runId)
            .map((page) => pageFromBackground(page, job))
            .map((page) => ({ ...page, illustrations: stored.get(page.pageNumber)?.illustrations ?? [] }));
          await saveProgress(id, imported);
          if (!active) return;
          nativeCursor.current.offset += job.results.length;
          for (const result of job.results) {
            if (typeof result.elapsedMs === 'number') {
              nativeCursor.current.elapsedMs += result.elapsedMs;
              nativeCursor.current.timedPages++;
            }
          }
          if (job.results.length >= 12) delay = 0;
          if (imported.length) {
            setLibraryRevision((value) => value + 1);
            if (currentDocument.current === id) {
              const updates = new Map(imported.map((page) => [page.pageNumber, page]));
              for (const page of imported) checkpointRef.current.set(page.pageNumber, page);
              setPages((previous) => previous.map((page) => {
                const update = updates.get(page.pageNumber);
                if (!update) return page;
                return { ...update, illustrations: page.illustrations,
                  previewImageUrl: page.previewImageUrl };
              }));
            }
          }
        }
        const { offset: completed, elapsedMs, timedPages } = nativeCursor.current;
        if (job.results.length || job.copyMs !== undefined) {
          const pageMs = timedPages ? elapsedMs / timedPages : undefined;
          setNativeTiming((previous) => previous?.documentId === id &&
            previous.copyMs === job.copyMs && previous.pageMs === pageMs
            ? previous : { documentId: id, copyMs: job.copyMs, pageMs });
        }
        if (!job.running && completed === job.total) {
          await backgroundOcr.clear({ documentId: id });
          setNativeJob(undefined);
        } else setNativeJob({ job, completed });
        if (currentDocument.current === id) {
          setIsRunning(job.running);
          setIsPaused(!job.running && completed < job.total);
          if (job.error) setQueueError(job.error);
        }
      } catch (error) {
        if (active) setQueueError(error instanceof Error ? error.message : 'Falha ao recuperar o OCR em segundo plano.');
      } finally {
        if (active) timer = setTimeout(() => void check(), delay);
      }
    };
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  const forgetSavedBook = async (id: string) => {
    if (backgroundAvailable) {
      const job = await backgroundOcr.status({ after: 0 });
      if (job.documentId === id) await backgroundOcr.clear({ documentId: id });
    }
    if (currentDocument.current === id) {
      currentDocument.current = null;
      setDocumentId(null);
      setDocMeta(null);
      setPages([]);
      setIsPaused(false);
      sourceFileRef.current = null;
      pdfHandleRef.current?.cleanup();
      pdfHandleRef.current = null;
    }
  };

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

  const selectedPreview = pages.find((page) => page.pageNumber === selectedPageNum)?.previewImageUrl;
  useEffect(() => {
    const handle = pdfHandleRef.current;
    if (!handle || !docMeta || selectedPreview) return;

    let cancelled = false;
    renderPdfPageForOcr(handle.pdfDoc, selectedPageNum, 180)
      .then((rendered) => {
        if (cancelled || !isMountedRef.current || pdfHandleRef.current !== handle) return;
        const { evicted } = cachePreviewBounded(selectedPageNum, rendered.dataUrl);
        setPages((previous) => previous.map((page) => {
          if (page.pageNumber === selectedPageNum) {
            return { ...page, widthPt: rendered.widthPt, heightPt: rendered.heightPt, previewImageUrl: rendered.dataUrl };
          }
          return evicted.includes(page.pageNumber) ? { ...page, previewImageUrl: undefined } : page;
        }));
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, [selectedPageNum, selectedPreview, docMeta, cachePreviewBounded]);

  const processSinglePage = useCallback(
    async (
      pageNumber: number,
      options?: { heavy?: boolean },
    ): Promise<{ ok: boolean }> => {
      const handle = pdfHandleRef.current;
      if (!handle) return { ok: false };
      const useHeavy = options?.heavy ?? (precisionMode === 'heavy' || precisionMode === 'balanced');

      setQueueError(null);
      setPages((prev) =>
        prev.map((p) =>
          p.pageNumber === pageNumber ? { ...p, status: 'processing', errorMessage: undefined } : p,
        ),
      );

      try {
        const rendered = await renderPdfPageForOcr(
          handle.pdfDoc,
          pageNumber,
          useHeavy ? 360 : precisionMode === 'maximum' ? Math.max(260, targetDpi) : targetDpi,
          useHeavy,
        );
        if (pdfHandleRef.current !== handle) return { ok: false };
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

        const textBlocks = await recognizePage(
          rendered.dataUrl,
          languageMode,
          rendered.pixelWidth,
          rendered.pixelHeight,
          rendered.heightPt,
          resolveFontKey(fontHint),
        );
        if (pdfHandleRef.current !== handle) return { ok: false };
        if (!textBlocks.length && !rendered.isBlank) {
          throw new Error('Nenhum texto encontrado. Confira a página ou tente a leitura detalhada.');
        }

        if (!isMountedRef.current) return { ok: true };
        setPages((prev) =>
          prev.map((p) =>
            p.pageNumber === pageNumber
              ? {
                  ...p,
                  status: 'done',
                  detectedLanguage: languageMode === 'auto' ? 'Português + inglês' : languageMode,
                  dominantFontFamily: resolveFontKey(fontHint),
                  textBlocks,
                }
              : p,
          ),
        );
        return { ok: true };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Erro desconhecido no OCR.';
        if (!isMountedRef.current || pdfHandleRef.current !== handle) return { ok: false };
        setPages((prev) =>
          prev.map((p) =>
            p.pageNumber === pageNumber ? { ...p, status: 'error', errorMessage: message } : p,
          ),
        );
        setQueueError(message);
        return { ok: false };
      }
    },
    [cachePreviewBounded, fontHint, languageMode, precisionMode, selectedPageNum, targetDpi],
  );

  const runPageQueue = useCallback(
    async (pageNumbers: number[]) => {
      if (!docMeta || isReadingRegion || isRunning || pages.some((page) => page.status === 'processing')) return;
      const resumable = backgroundAvailable && nativeJob?.job.documentId === documentId;
      if (!pageNumbers.length && !resumable) return;

      pauseRequestedRef.current = false;
      setIsPaused(false);
      setIsRunning(true);
      setQueueError(null);

      if (backgroundAvailable && documentId && sourceFileRef.current) {
        setPreparingBackground(true);
        try {
          const current = await backgroundOcr.status({ after: 0 });
          if (current.documentId === documentId && !current.running) {
            await backgroundOcr.start();
          } else if (current.documentId) {
            throw new Error('Há outro trabalho Android salvo. Consulte Meus livros.');
          } else {
            setNativeTiming(undefined);
            const enhance = precisionMode === 'heavy' || precisionMode === 'balanced';
            await startBackgroundOcr(documentId, sourceFileRef.current, pageNumbers, languageMode,
              resolveFontKey(fontHint), enhance ? 360 : precisionMode === 'maximum' ? Math.max(260, targetDpi) : targetDpi, enhance);
          }
        } catch (error) {
          setIsRunning(false);
          setQueueError(error instanceof Error ? error.message : 'Não foi possível iniciar o OCR em segundo plano.');
        } finally {
          setPreparingBackground(false);
        }
        return;
      }

      let cursor = 0;


      const worker = async () => {
        while (cursor < pageNumbers.length) {
          if (pauseRequestedRef.current || !isMountedRef.current) break;
          const pageNum = pageNumbers[cursor++];
          await processSinglePage(pageNum);
        }
      };

      await worker();
      pendingQueueRef.current = pageNumbers.slice(cursor);

      if (isMountedRef.current) {
        setIsRunning(false);
        if (pauseRequestedRef.current) {
          setIsPaused(true);
        }
      }
    },
    [docMeta, documentId, isReadingRegion, isRunning, pages, processSinglePage, precisionMode, languageMode, fontHint, targetDpi, nativeJob],
  );

  const handleStartOcr = useCallback(async () => {
    if (!docMeta) return;
    const start = Math.max(1, Math.min(rangeStart, docMeta.totalPages));
    const end = Math.max(start, Math.min(rangeEnd, docMeta.totalPages));
    if (isPaused && (backgroundAvailable || pendingQueueRef.current.length)) {
      await runPageQueue(pendingQueueRef.current);
      return;
    }
    const list: number[] = [];
    for (let p = start; p <= end; p++) {
      if (pages[p - 1]?.status === 'pending') list.push(p);
    }
    await runPageQueue(list);
  }, [docMeta, isPaused, pages, rangeEnd, rangeStart, runPageQueue]);

  const handleRetryErrors = useCallback(async () => {
    const errorPageNumbers = pages.filter((p) => p.status === 'error').map((p) => p.pageNumber);
    await runPageQueue(errorPageNumbers);
  }, [pages, runPageQueue]);

  const handlePauseOcr = () => {
    if (backgroundAvailable) {
      void backgroundOcr.pause().catch((error: Error) => setQueueError(error.message));
    }
    pauseRequestedRef.current = true;
    setIsPaused(true);
  };

  const handleUpdateTextBlock = (pageNumber: number, blockId: string, patch: Partial<TextBlock>) => {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              textBlocks: p.textBlocks.map((b) => (b.id === blockId ? { ...b, ...patch, lines: patch.text === undefined ? b.lines : undefined } : b)),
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
              status: 'done',
              errorMessage: undefined,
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

  const handleOcrCropRegions = useCallback(
    async (pageNumber: number, selections: OcrSelection[]) => {
      const handle = pdfHandleRef.current;
      const targetPage = pages.find((page) => page.pageNumber === pageNumber);
      if (!handle || !targetPage) throw new Error('Abra a página antes de ler os trechos.');
      setIsReadingRegion(true);
      try {
        const recovered: { box: NormalizedBox; blocks: TextBlock[]; id: string }[] = [];
        const failed: { selection: OcrSelection; message: string }[] = [];
        let duplicates = 0;
        let textBlocks = targetPage.textBlocks;
        for (const selection of selections) {
          const { box, polygon } = selection;
          try {
            const rendered = await renderPdfPageForOcr(handle.pdfDoc, pageNumber, 360, true, box, polygon);
            const heightPt = rendered.heightPt * (box.ymax - box.ymin) / 1000;
            const read = (segmentation: 'paragraph' | 'sparse') => recognizePage(
              rendered.dataUrl, languageMode, rendered.pixelWidth, rendered.pixelHeight,
              heightPt, resolveFontKey(fontHint), segmentation,
            );
            let blocks = await read('paragraph');
            if (!blocks.length) blocks = await read('sparse');
            if (!blocks.length) throw new Error('Nenhum texto encontrado. Ajuste a seleção ou digite o trecho manualmente.');
            const id = `recorte-${crypto.randomUUID()}`;
            const merged = mergeOcrRegion(textBlocks, blocks, box, id);
            if (merged.length === textBlocks.length) {
              duplicates++;
              continue;
            }
            recovered.push({ box, blocks, id });
            textBlocks = merged;
          } catch (error) {
            failed.push({ selection, message: error instanceof Error ? error.message : 'Falha ao ler o trecho.' });
          }
        }
        if (pdfHandleRef.current === handle && recovered.length) {
          setPages((previous) => previous.map((page) => page.pageNumber === pageNumber ? {
            ...page,
            textBlocks: recovered.reduce((blocks, entry) => mergeOcrRegion(blocks, entry.blocks, entry.box, entry.id), page.textBlocks),
            status: 'done', errorMessage: undefined,
            detectedLanguage: languageMode === 'auto' ? 'Português + inglês' : languageMode,
          } : page));
        }
        return { added: recovered.length, duplicates, failed };
      } finally {
        setIsReadingRegion(false);
      }
    },
    [fontHint, languageMode, pages],
  );

  const markImagePage = (pageNumber: number) => {
    setPages((previous) => previous.map((page) => page.pageNumber === pageNumber
      ? { ...page, status: 'image', errorMessage: undefined }
      : page));
    setPageActions(null);
    setQueueError(null);
  };

  const triggerDownload = async (blob: Blob, filename: string) => {
    if (usesNativeExports()) {
      await shareExport(blob, filename);
      setLastExportedFile({ filename, sizeBytes: blob.size });
      return;
    }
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
    const exportTotal = docMeta.totalPages;
    setExportProgress({ current: 0, total: exportTotal });

    try {
      const onProgress = (current: number, total: number) => setExportProgress({ current, total });
      const pdfBytes = mode === 'preserve-scan' && sourceFileRef.current
        ? await addSearchableLayer(sourceFileRef.current, handle.pdfDoc, pages, onProgress)
        : await buildFaithfulPdf({
        pdfProxy: handle.pdfDoc,
        pages,
        mode,
        globalFontOverride,
        onProgress,
      });

      const bytes = pdfBytes as Uint8Array<ArrayBuffer>;
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const baseName = docMeta.fileName.replace(/\.pdf$/i, '');
      const suffix = mode === 'reconstructed' ? '_reconstruido_ocr.pdf' : mode === 'searchable-overlay' ? '_compacto_ocr.pdf' : '_pesquisavel_ocr.pdf';
      await triggerDownload(blob, `${baseName}${suffix}`);
    } catch (err: unknown) {
      setExportError(err instanceof Error ? err.message : 'Erro ao gerar arquivo PDF final.');
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

  const handleExportTxt = async () => {
    if (!docMeta) return;
    setExportError(null);
    const content = pages
      .map(
        (p) =>
          `=== Página ${p.pageNumber} ===\n\n${p.status === 'image' ? '[Página com imagem]' : p.status === 'done' ? p.textBlocks.map((b) => b.text).join('\n\n') : '[OCR pendente ou com falha]'}`,
      )
      .join('\n\n\n');

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    try {
      await triggerDownload(blob, `${docMeta.fileName.replace(/\.pdf$/i, '')}_texto_extraido.txt`);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Não foi possível salvar o texto.');
    }
  };

  const completedPagesCount = pages.filter((p) => p.status === 'done').length;
  const hasExportablePages = completedPagesCount > 0 || pages.some((page) => page.status === 'image');
  const selectPage = (page: number) => {
    setSelectedPageNum(page);
    if (window.matchMedia('(max-width: 1023px)').matches) inspectorRef.current?.scrollIntoView();
  };
  const busy = isReadingRegion || isOpeningPdf || isExporting || isRunning || pages.some((page) => page.status === 'processing');
  const timingLabel = nativeTiming && [
    nativeTiming.copyMs !== undefined ? `Cópia inicial: ${(nativeTiming.copyMs / 1000).toFixed(1)} s` : null,
    nativeTiming.pageMs !== undefined ? `Média de processamento: ${(nativeTiming.pageMs / 1000).toFixed(1)} s por página` : null,
  ].filter(Boolean).join(' · ');
  const activePage = pages.find((p) => p.pageNumber === selectedPageNum) ?? null;
  const reviewPages = onlyErrors ? pages.filter((page) => page.status === 'error') : pages;
  const previousPage = reviewPages.reduce<number | undefined>((previous, page) =>
    page.pageNumber < selectedPageNum ? page.pageNumber : previous, undefined);
  const nextPage = reviewPages.find((page) => page.pageNumber > selectedPageNum)?.pageNumber;

  return (
    <div className="flex min-h-dvh w-full min-w-0 flex-col bg-slate-50 text-slate-900 lg:h-dvh">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && !busy) void loadPdfFile(f);
          e.target.value = '';
        }}
      />

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex min-h-14 min-w-0 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6 lg:gap-4">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="#studio"
          onClick={(e) => {
            e.preventDefault();
            setActiveSection('studio');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          LeitorOCR
        </a>

        {/* Zone 2: 4 Single-line Navigation Links */}
        <nav className="hidden min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm font-medium text-slate-600 lg:flex">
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
          <button type="button" onClick={() => setActiveSection('books')}
            className={activeSection === 'books' ? 'font-semibold text-blue-700' : 'hover:text-slate-900'}>
            Meus livros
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
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Abrir PDF
          </button>
        </div>
      </header>

      {/* Mobile Navigation Strip */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-200 bg-white px-3 py-1 text-xs font-medium lg:hidden">
        {(
          [
            ['studio', 'Estúdio OCR'],
            ['books', 'Meus livros'],
            ['fonts', 'Catálogo Tipográfico'],
            ['python', 'Script Python'],
            ['export', 'Exportação'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveSection(key)}
            className={`min-h-9 py-1 ${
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
          <div className="mx-auto max-w-[960px] space-y-6 break-words px-4 py-8 sm:px-6">
            <div className="border-b border-slate-200 pb-5 space-y-1.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Exportar PDF e texto
              </h1>
              <p className="text-sm text-slate-600">
                {docMeta
                  ? `${docMeta.fileName} · ${completedPagesCount} de ${docMeta.totalPages} páginas com OCR. O PDF mantém todas as páginas.`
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
                {lastExportedFile.url && <a
                  href={lastExportedFile.url}
                  download={lastExportedFile.filename}
                  className="min-h-[40px] px-4 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  Baixar Arquivo Agora
                </a>}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5">
                <div className="space-y-2">
                  <h2 className="text-base font-semibold text-slate-900">
                    PDF pesquisável · preservar digitalização
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Mantém as páginas originais e adiciona texto invisível onde o OCR já foi concluído.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!hasExportablePages || isExporting}
                  onClick={() => void handleExportPdf('preserve-scan')}
                  className="w-full min-h-[44px] py-2.5 px-4 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2"
                >
                  {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  Baixar PDF pesquisável
                </button>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5">
                <div className="space-y-2">
                  <h2 className="text-base font-semibold text-slate-900">
                    PDF compacto · imagens recomprimidas
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Mantém a disposição das páginas e reduz a resolução das imagens. O tamanho final depende da digitalização.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!hasExportablePages || isExporting}
                  onClick={() => void handleExportPdf('searchable-overlay')}
                  className="w-full min-h-[44px] py-2.5 px-4 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2"
                >
                  {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  Baixar PDF compacto
                </button>
              </div>

            </div>

            {isExporting && exportProgress && (
              <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between text-xs text-slate-700">
                <span>Gerando PDF…</span>
                <span className="font-mono tabular-nums font-semibold">
                  {exportProgress.current} / {exportProgress.total}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Texto por página (.txt)</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Blocos em ordem de leitura. Páginas pendentes ou com falha são marcadas.
                </p>
              </div>
              <button
                type="button"
                disabled={!hasExportablePages}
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

      {activeSection === 'books' && (
        <main className="flex-1 overflow-y-auto">
          {nativeJob && (
            <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3 px-4 pt-5 text-sm">
              <p role="status">OCR em segundo plano · {nativeJob.completed}/{nativeJob.job.total} · {nativeJob.job.running ? 'Em execução' : 'Pausado'}</p>
              <button type="button" className="min-h-10 rounded border px-3" onClick={() => {
                const action = nativeJob.job.running ? backgroundOcr.pause() : backgroundOcr.start();
                void action.catch((error: Error) => setQueueError(error.message));
              }}>{nativeJob.job.running ? 'Pausar OCR' : 'Retomar OCR em segundo plano'}</button>
              {(queueError || nativeJob.job.error) && <p role="alert">{nativeJob.job.error || queueError}</p>}
            </div>
          )}
          {timingLabel && <p className="mx-auto max-w-3xl px-4 pt-3 text-xs text-slate-600">{timingLabel}</p>}
          <SavedBooks busy={busy || !!nativeJob?.job.running} revision={libraryRevision}
            onOpen={() => fileInputRef.current?.click()} onDownload={triggerDownload} onForget={forgetSavedBook} />
        </main>
      )}

      {activeSection === 'studio' && (
        <main className="flex-1 flex flex-col lg:flex-row min-h-0 lg:overflow-hidden">
          {/* Left Workspace Sidebar (280px) */}
          <aside className="w-full lg:w-[290px] bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col shrink-0 lg:min-h-0 lg:overflow-y-auto">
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
                    OCR no dispositivo, sem chave de API.
                  </p>
                </div>
              )}

              {docMeta && <details className="text-xs text-slate-700">
                <summary className="cursor-pointer py-2 font-semibold">Configurações de leitura</summary>
                <div className="space-y-3">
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
                <span className="text-xs font-medium text-slate-700">Fonte de edição</span>
                <select
                  value={fontHint}
                  onChange={(e) => setFontHint(e.target.value as FontKey | 'auto')}
                  className="w-full h-9 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                >
                  <option value="auto">Padrão (EB Garamond)</option>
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
                    <option value="fast">Padrão</option>
                    <option value="balanced">Contraste reforçado</option>
                    <option value="maximum">Alta resolução</option>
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


                </div>
              </div>

                </div>
              </details>}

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
                      disabled={busy || (!isPaused && !pages.some((page) => page.status === 'pending'))}
                      onClick={() => void handleStartOcr()}
                      className="w-full h-10 px-4 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors inline-flex items-center justify-center gap-2"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {isPaused ? 'Retomar OCR' : 'Processar páginas pendentes'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={preparingBackground}
                      onClick={handlePauseOcr}
                      className="w-full h-10 px-4 text-xs font-medium text-slate-900 bg-amber-100 border border-amber-300 rounded-lg hover:bg-amber-200 transition-colors inline-flex items-center justify-center gap-2"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      {preparingBackground ? 'Preparando PDF para segundo plano…' : 'Pausar fila'}
                    </button>
                  )}

                  {hasExportablePages && (
                    <div className="space-y-2 pt-1">
                      <button type="button" onClick={() => setActiveSection('export')}
                        className="w-full min-h-10 px-3 rounded-lg bg-slate-100 text-xs font-medium">
                        Exportar PDF e texto
                      </button>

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

                      {lastExportedFile?.url && !isExporting && (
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
                  disabled={busy}
                  onClick={() => void handleRetryErrors()}
                  className="w-full min-h-[40px] px-3 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 transition-colors"
                >
                  Reprocessar Páginas com Erro ({pages.filter((p) => p.status === 'error').length})
                </button>
              )}

              {timingLabel && nativeTiming?.documentId === documentId && (
                <p className="text-xs text-slate-600">{timingLabel}</p>
              )}
              {progressNotice && <p role="status" className="text-xs text-slate-600">{progressNotice}</p>}
              {queueError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{queueError}</span>
                </div>
              )}
            </div>

            {docMeta && (
              <form className="flex items-center gap-2 border-b px-3 py-2 text-xs" onSubmit={(event) => {
                event.preventDefault();
                const page = pageJumpRef.current?.valueAsNumber;
                if (page && page >= 1 && page <= docMeta.totalPages) selectPage(page);
              }}>
                <input ref={pageJumpRef} type="number" min={1} max={docMeta.totalPages} required
                  aria-label="Número da página" placeholder="Página" className="w-20 rounded border px-2 py-1.5" />
                <button className="rounded bg-slate-100 px-2 py-1.5">Ir</button>
                <label className="ml-auto flex items-center gap-1.5">
                  <input type="checkbox" checked={onlyErrors} onChange={(event) => setOnlyErrors(event.target.checked)} />
                  Só erros
                </label>
              </form>
            )}
            {/* Compact Page Queue Table */}
            <div className="max-h-40 lg:max-h-none lg:min-h-40 lg:flex-1 overflow-y-auto divide-y divide-slate-100">
              {reviewPages.map((p) => {
                const isSelected = p.pageNumber === selectedPageNum;
                const status = { done: 'Concluída', processing: 'Lendo…', error: 'Erro', pending: 'Na fila', image: 'Imagem' }[p.status];
                const expanded = pageActions === p.pageNumber;
                const retry = (heavy: boolean) => {
                  setPageActions(null);
                  if (!busy) void processSinglePage(p.pageNumber, { heavy });
                };
                return (
                  <div key={p.pageNumber} className={isSelected ? 'bg-blue-50/70' : ''}>
                    <div className="flex items-center">
                      <button type="button" onClick={() => selectPage(p.pageNumber)}
                        className="min-h-11 flex-1 px-3 text-left text-xs font-medium hover:bg-slate-50">
                        Pág. {String(p.pageNumber).padStart(3, '0')}
                      </button>
                      <button type="button" aria-expanded={expanded}
                        aria-label={`${status} · ações da página ${p.pageNumber}`}
                        onClick={() => setPageActions(expanded ? null : p.pageNumber)}
                        className={`flex min-h-11 items-center gap-1.5 px-3 text-xs ${p.status === 'error' ? 'text-red-700' : 'text-slate-600'}`}>
                        {p.status === 'error' && <AlertCircle className="h-4 w-4" />}
                        {p.status === 'image' && <ImageIcon className="h-4 w-4 text-blue-700" />}
                        {p.status === 'done' && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                        {p.status === 'processing' && <Loader2 className="h-4 w-4 animate-spin" />}
                        {status}
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </div>
                    {expanded && (
                      <div className="grid gap-1 px-2 pb-2 text-xs">
                        <button type="button" disabled={busy} onClick={() => retry(false)}
                          className="flex min-h-10 items-center gap-2 rounded bg-slate-100 px-2 text-left disabled:opacity-50">
                          <RefreshCw className="h-4 w-4" /> Reprocessar página {p.pageNumber}
                        </button>
                        <button type="button" disabled={busy} onClick={() => retry(true)}
                          className="flex min-h-10 items-center gap-2 rounded bg-blue-100 px-2 text-left disabled:opacity-50">
                          <Zap className="h-4 w-4" /> Leitura detalhada da página {p.pageNumber}
                        </button>
                        {p.status !== 'image' && (
                          <button type="button" disabled={busy} onClick={() => markImagePage(p.pageNumber)}
                            className="flex min-h-10 items-center gap-2 rounded bg-slate-100 px-2 text-left disabled:opacity-50">
                            <ImageIcon className="h-4 w-4" /> Marcar página {p.pageNumber} como imagem
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Main Inspection Viewport */}
          <section ref={inspectorRef} className="flex-1 min-w-0 min-h-0 flex flex-col bg-slate-50">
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
                      Abra um livro digitalizado, confira a leitura de algumas páginas e exporte um PDF pesquisável e um arquivo de texto. O reconhecimento em português e inglês acontece no dispositivo.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <button
                      type="button"
                      disabled={busy}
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
                      <p className="font-semibold text-slate-900">Leitura por blocos</p>
                      <p>O aplicativo abre o PDF progressivamente. A exportação depende da memória disponível.</p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-semibold text-slate-900">Desenhos Preservados</p>
                      <p>O PDF pesquisável mantém as imagens nas páginas originais.</p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-semibold text-slate-900">13 Fontes + Script Python</p>
                      <p>OCR local em português e inglês.</p>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <PageInspector
                key={activePage.pageNumber}
                page={activePage}
                viewMode={inspectorView}
                setViewMode={setInspectorView}
                previousPage={previousPage}
                nextPage={nextPage}
                errorsOnly={onlyErrors}
                onSelectPage={selectPage}
                queueBusy={busy}
                globalFontOverride={globalFontOverride}
                onUpdateTextBlock={handleUpdateTextBlock}
                onAddTextBlock={handleAddTextBlock}
                onDeleteTextBlock={handleDeleteTextBlock}
                onReplacePageBlocks={handleReplacePageBlocks}
                onAddIllustration={handleAddIllustration}
                onDeleteIllustration={handleDeleteIllustration}
                onOcrCropRegions={handleOcrCropRegions}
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
