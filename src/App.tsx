import { needsCropComparison } from './lib/cropQuality';
import { formatsAfterEdit } from './lib/textFormatting';
import { askLocalAi } from './lib/localAi';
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
  RotateCcw,
  Trash2,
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
import { useUndoHistory } from './lib/useUndoHistory';
import { compareVisualLine, compareWatermarkReadings, locateVisualIssue, matchesSavedText } from './lib/visualReview';
import { recognizeVision, type VisionSettings } from './lib/visionOcr';
import { MAX_OCR_WORKERS, recognizePage } from './lib/localOcr';
import { formatOcrDiagnostics, type OcrSample } from './lib/ocrDiagnostics';
import { version as appVersion } from '../package.json';
import { addSearchableLayer } from './lib/preservePdf';
import { shareExport, usesNativeExports } from './lib/saveExport';
import { buildFaithfulPdf } from './lib/pdfReconstructor';
import { generateSampleScannedPdf } from './lib/sampleScannedPdf';
import { applyBlockTextReread, insertBlocksInReadingOrder, mergeOcrRegion, pageCoordinates } from './lib/mergeOcrRegion';
import { PageInspector, type InspectorView } from './components/PageInspector';
import { TranslationEditor } from './components/TranslationEditor';
import { FontCatalogView } from './components/FontCatalogView';
import { PythonPipelineView } from './components/PythonPipelineView';
import type {
  ExportMode,
  FontKey,
  IllustrationRegion,
  LanguageMode,
  NormalizedBox,
  OcrSelection, VisualCandidate,
  PageOcrResult,
  PdfDocumentMeta,
  PrecisionMode,
  TextBlock,
} from './types/ocr';

type ActiveSection = 'studio' | 'books' | 'fonts' | 'python' | 'export';
const isDesktop = import.meta.env.MODE === 'desktop' && location.protocol === 'leitorocr:';
const ocrWorkerOptions = Array.from({ length: MAX_OCR_WORKERS }, (_, index) => index + 1);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

const MAX_CACHED_PREVIEWS = 5;

export default function App() {
  const [translationDocument, setTranslationDocument] = useState<string | null>(null);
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
  const [boostContrast, setBoostContrast] = useState(false);
  const [suppressBackground, setSuppressBackground] = useState(false);
  const [targetDpi, setTargetDpi] = useState<number>(200);

  const [pageActions, setPageActions] = useState<number | null>(null);
  const [isReadingRegion, setIsReadingRegion] = useState(false);
  const [onlyAiReview, setOnlyAiReview] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const pageJumpRef = useRef<HTMLInputElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const [rangeStart, setRangeStart] = useState<number>(1);
  const [rangeEnd, setRangeEnd] = useState<number>(1);

  // Processing queue state
  const [preparingBackground, setPreparingBackground] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [ocrWorkers, setOcrWorkers] = useState(1);
  const [ocrEngine, setOcrEngine] = useState('classic');
  const [translationWorking, setTranslationWorking] = useState(false);
  const [triage, setTriage] = useState<{ done: number; total: number; marked: number }>();
  const [triageNotice, setTriageNotice] = useState('');
  const [reviewingVisual, setReviewingVisual] = useState(false);
  const [visionSettings, setVisionSettings] = useState<VisionSettings>();
  const [visionError, setVisionError] = useState('');
  const [configuringVision, setConfiguringVision] = useState(false);
  const visualOcr = isDesktop && ocrEngine === 'vision';

  useEffect(() => {
    if (!isDesktop) return;
    void window.leitorocrVision?.settings().then(setVisionSettings).catch(() =>
      setVisionError('Não foi possível carregar a configuração do motor visual.'));
  }, []);

  const configureVision = async (cpu?: boolean) => {
    if (!window.leitorocrVision || configuringVision) return;
    setConfiguringVision(true);
    setVisionError('');
    try {
      setVisionSettings(cpu === undefined ? await window.leitorocrVision.chooseFolder() : await window.leitorocrVision.setCpu(cpu));
    } catch (error) {
      setVisionError(error instanceof Error ? error.message : 'Não foi possível configurar a leitura visual.');
    } finally {
      setConfiguringVision(false);
    }
  };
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
  const { count: undoCount, record: recordUndo, take: takeUndo, clear: clearUndo, endGroup: endTextEdit } =
    useUndoHistory<Omit<PageOcrResult, 'previewImageUrl'>>();
  const rememberPage = useCallback((page: PageOcrResult | undefined, group?: string) => {
    if (!page) return;
    const { previewImageUrl: _preview, ...snapshot } = page;
    recordUndo(snapshot, group);
  }, [recordUndo]);
  const diagnosticRef = useRef<{ collecting: boolean; startedAt: number; samples: OcrSample[] } | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagnosticCount, setDiagnosticCount] = useState(0);
  const [diagnosticError, setDiagnosticError] = useState('');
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
    clearUndo();
    diagnosticRef.current = null;
    setDiagnosing(false);
    setDiagnosticCount(0);
    setDiagnosticError('');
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
      setTriageNotice('');
      setOnlyAiReview(false);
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
  }, [clearUndo]);

  useEffect(() => {
    if (!documentId) return;
    const saved = checkpointRef.current;
    const changed = pages.filter((page) => {
      const previous = saved.get(page.pageNumber);
      if (page.status === 'processing' ||
        (page.status === 'pending' && !page.excluded && !page.illustrations.length && !page.visualReview && !previous)) return false;
      return !previous || previous.status !== page.status || previous.excluded !== page.excluded || previous.imageTextLayer !== page.imageTextLayer || previous.textBlocks !== page.textBlocks ||
        previous.illustrations !== page.illustrations || previous.visualReview !== page.visualReview || previous.aiTriageHash !== page.aiTriageHash || previous.errorMessage !== page.errorMessage;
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
      setTriageNotice('');
      setOnlyAiReview(false);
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
      options?: { heavy?: boolean; watermark?: boolean; workerIndex?: number },
    ): Promise<{ ok: boolean }> => {
      const handle = pdfHandleRef.current;
      if (!handle) return { ok: false };
      const suppressWatermark = options?.watermark ?? suppressBackground;
      const useHeavy = options?.heavy === true || boostContrast;
      const requestedDpi = options?.heavy ? Math.max(360, targetDpi) : targetDpi;
      const precisionMode: PrecisionMode = suppressWatermark ? 'heavy' : useHeavy ? 'balanced' : 'fast';
      const workerIndex = options?.workerIndex ?? 0;
      if (visualOcr && !visionSettings?.folder) {
        setQueueError('Escolha a pasta do modelo visual antes de iniciar a leitura.');
        return { ok: false };
      }
      const diagnostic = diagnosticRef.current?.collecting ? diagnosticRef.current : null;
      const started = diagnostic ? performance.now() : 0;
      const sample: OcrSample | undefined = diagnostic ? {
        page: pageNumber,
        engine: visualOcr ? 'visual' : 'tesseract',
        worker: workerIndex + 1,
        startOffsetMs: started - diagnostic.startedAt,
        language: languageMode,
        mode: precisionMode,
        enhanced: useHeavy,
        requestedDpi,
        totalMs: 0,
        status: 'render-error',
      } : undefined;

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
          requestedDpi,
          useHeavy,
          undefined,
          undefined,
          false,
          suppressWatermark,
        );
        if (pdfHandleRef.current !== handle) return { ok: false };
        if (sample) {
          sample.preparationMs = performance.now() - started;
          sample.pixels = [rendered.pixelWidth, rendered.pixelHeight];
          sample.effectiveDpi = 72 * Math.max(rendered.pixelWidth, rendered.pixelHeight) /
            Math.max(rendered.widthPt, rendered.heightPt);
          sample.status = 'ocr-error';
        }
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

        // Skip recognition on blank separator pages outside detailed OCR.
        if (rendered.isBlank && !useHeavy) {
          if (sample) sample.status = 'blank';
          if (!isMountedRef.current) return { ok: true };
          setPages((prev) =>
            prev.map((p) =>
              p.pageNumber === pageNumber
                ? {
                    ...p,
                    status: 'done',
                    detectedLanguage: 'blank',
                    ocrEngine: visualOcr ? 'vision' : 'classic',
                    imageTextLayer: false,
                    dominantFontFamily: 'eb-garamond',
                    paperTintHex: '#FFFFFF',
                    textBlocks: [],
                  }
                : p,
            ),
          );
          return { ok: true };
        }

        const recognitionStart = sample ? performance.now() : 0;
        const visualResult = visualOcr
          ? await recognizeVision(rendered.dataUrl, rendered.heightPt, resolveFontKey(fontHint), languageMode, false, false, suppressWatermark)
          : undefined;
        if (visualResult && sample) sample.recognitionMs = performance.now() - recognitionStart;
        const textBlocks = visualResult?.blocks ?? await recognizePage(
          rendered.dataUrl,
          languageMode,
          rendered.pixelWidth,
          rendered.pixelHeight,
          rendered.heightPt,
          resolveFontKey(fontHint),
          'page',
          sample,
          workerIndex,
        );
        if (pdfHandleRef.current !== handle) return { ok: false };
        if (!visualResult && !textBlocks.length && !rendered.isBlank) {
          if (sample) sample.status = 'no-text';
          throw new Error('Nenhum texto encontrado. Confira a página ou tente a leitura detalhada.');
        }

        if (sample) sample.status = visualResult?.kind === 'image' ? 'image' : !textBlocks.length ? 'blank' : 'ok';
        if (!isMountedRef.current) return { ok: true };
        setPages((prev) =>
          prev.map((p) =>
            p.pageNumber === pageNumber
              ? {
                  ...p,
                  status: visualResult?.kind === 'image' ? 'image' : 'done',
                  ocrEngine: visualOcr ? 'vision' : 'classic',
                  imageTextLayer: visualResult?.kind === 'image' && textBlocks.length > 0,
                  detectedLanguage: visualOcr ? 'Modelo visual' : languageMode === 'auto' ? 'Português + inglês' : languageMode,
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
      } finally {
        if (sample && diagnostic && diagnosticRef.current === diagnostic && isMountedRef.current) {
          sample.totalMs = performance.now() - started;
          if (sample.preparationMs === undefined) sample.preparationMs = sample.totalMs;
          diagnostic.samples.push(sample);
          setDiagnosticCount(diagnostic.samples.length);
        }
      }
    },
    [cachePreviewBounded, fontHint, languageMode, boostContrast, suppressBackground, selectedPageNum, targetDpi, visualOcr, visionSettings?.folder],
  );

  const runPageQueue = useCallback(
    async (pageNumbers: number[]) => {
      const handle = pdfHandleRef.current;
      if (!handle || !docMeta || isReadingRegion || isRunning || pages.some((page) => page.status === 'processing')) return;
      const resumable = backgroundAvailable && nativeJob?.job.documentId === documentId;
      if (!pageNumbers.length && !resumable) return;
      if (visualOcr && !visionSettings?.folder) {
        setQueueError('Escolha a pasta do modelo visual antes de iniciar a leitura.');
        return;
      }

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
            await startBackgroundOcr(documentId, sourceFileRef.current, pageNumbers, languageMode,
              resolveFontKey(fontHint), targetDpi, boostContrast, suppressBackground);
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
      const worker = async (workerIndex: number) => {
        while (cursor < pageNumbers.length && pdfHandleRef.current === handle &&
          !pauseRequestedRef.current && isMountedRef.current) {
          const pageNum = pageNumbers[cursor++];
          await processSinglePage(pageNum, { workerIndex });
        }
      };

      const workers = Math.min(pageNumbers.length, isDesktop && !visualOcr ? ocrWorkers : 1);
      await Promise.all(Array.from({ length: workers }, (_, index) => worker(index)));
      if (pdfHandleRef.current !== handle) return;
      pendingQueueRef.current = pageNumbers.slice(cursor);

      if (isMountedRef.current) {
        setIsRunning(false);
        if (pauseRequestedRef.current) {
          setIsPaused(true);
        }
      }
    },
    [docMeta, documentId, isReadingRegion, isRunning, pages, processSinglePage, boostContrast, suppressBackground, languageMode, fontHint, targetDpi, nativeJob, ocrWorkers, visualOcr, visionSettings?.folder],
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
      if (pages[p - 1]?.status === 'pending' && !pages[p - 1]?.excluded) list.push(p);
    }
    await runPageQueue(list);
  }, [docMeta, isPaused, pages, rangeEnd, rangeStart, runPageQueue]);

  const handleRetryErrors = useCallback(async () => {
    const errorPageNumbers = pages.filter((p) => !p.excluded && p.status === 'error').map((p) => p.pageNumber);
    await runPageQueue(errorPageNumbers);
  }, [pages, runPageQueue]);

  const handlePauseOcr = () => {
    if (backgroundAvailable) {
      void backgroundOcr.pause().catch((error: Error) => setQueueError(error.message));
    }
    pauseRequestedRef.current = true;
    setIsPaused(true);
  };

  const runReviewOcr = (pageNumber: number, heavy?: boolean) => {
    rememberPage(pages.find((page) => page.pageNumber === pageNumber));
    void processSinglePage(pageNumber, { heavy });
  };

  const handleUpdateTextBlock = (pageNumber: number, blockId: string, patch: Partial<TextBlock>, typing = false) => {
    rememberPage(pages.find((page) => page.pageNumber === pageNumber), typing ? `${pageNumber}:${blockId}` : undefined);
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              textBlocks: p.textBlocks.map((b) => (b.id === blockId ? { ...b, ...patch, formats: patch.text === undefined ? patch.formats ?? b.formats : formatsAfterEdit(b, patch.text), lines: patch.text === undefined ? patch.lines ?? b.lines : undefined } : b)),
            }
          : p,
      ),
    );
  };

  const handleAddTextBlock = (pageNumber: number, block: TextBlock) => {
    rememberPage(pages.find((page) => page.pageNumber === pageNumber));
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              status: 'done',
              errorMessage: undefined,
              textBlocks: insertBlocksInReadingOrder(p.textBlocks, [block]),
            }
          : p,
      ),
    );
  };

  const handleDeleteTextBlock = (pageNumber: number, blockId: string) => {
    rememberPage(pages.find((page) => page.pageNumber === pageNumber));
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
    rememberPage(pages.find((page) => page.pageNumber === pageNumber));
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
    rememberPage(pages.find((page) => page.pageNumber === pageNumber));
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
    rememberPage(pages.find((page) => page.pageNumber === pageNumber));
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

  const readVisualArea = useCallback(async (pdf: NonNullable<typeof pdfHandleRef.current>['pdfDoc'], pageNumber: number, selection?: OcrSelection,
    textOverImage = false): Promise<VisualCandidate[]> => {
    const box = selection?.box;
    const rendered = await renderPdfPageForOcr(pdf, pageNumber, Math.max(box ? 450 : 300, targetDpi),
      !!box && !textOverImage, box, selection?.polygon, textOverImage);
    const height = rendered.heightPt * (box ? (box.ymax - box.ymin) / 1000 : 1);
    const read = async (image: string, watermarkHint: boolean) =>
      (await recognizeVision(image, height, resolveFontKey(fontHint), languageMode, !!box, true, watermarkHint)).blocks;
    let blocks: VisualCandidate[];
    if (rendered.filteredDataUrl) {
      let original: TextBlock[] = [];
      let filtered: TextBlock[] = [];
      let originalError: unknown;
      try { original = await read(rendered.dataUrl, textOverImage); } catch (error) { originalError = error; }
      try { filtered = await read(rendered.filteredDataUrl, textOverImage); } catch (error) {
        if (!original.length) throw originalError ?? error;
      }
      if (!filtered.length && !original.length && originalError) throw originalError;
      blocks = compareWatermarkReadings(original, filtered);
    } else {
      blocks = await read(rendered.dataUrl, textOverImage);
    }
    return blocks.map((block) => ({
      ...block, ...(box ? pageCoordinates(block, box) : {}), id: `sugestao-${crypto.randomUUID()}`,
    }));
  }, [fontHint, languageMode, targetDpi]);

  const reviewSelectedRegions = async (pageNumber: number, selections: OcrSelection[], textOverImage = false) => {
    const handle = pdfHandleRef.current;
    const target = pages.find((page) => page.pageNumber === pageNumber);
    if (!handle || !target || !visionSettings?.folder || busy) throw new Error('Configure a IA visual e aguarde a fila.');
    setIsReadingRegion(true);
    const failed: { selection: OcrSelection; message: string }[] = [];
    const proposals: VisualCandidate[] = [];
    let added = 0;
    let duplicates = 0;
    try {
      for (const selection of selections) {
        try {
          const results = await readVisualArea(handle.pdfDoc, pageNumber, selection, textOverImage);
          if (!results.length) throw new Error('Nenhuma linha legível. Ajuste a área ou digite o trecho.');
          const lines = results.filter((block) => !matchesSavedText(block, [...target.textBlocks, ...proposals]));
          if (!lines.length) duplicates++;
          else { proposals.push(...lines); added++; }
        } catch (error) {
          failed.push({ selection, message: error instanceof Error ? error.message : 'Falha ao ler a seleção.' });
        }
      }
      if (proposals.length && pdfHandleRef.current === handle) {
        rememberPage(target);
        setPages((previous) => previous.map((page) => page.pageNumber === pageNumber ? {
          ...page, visualReview: {
            ...page.visualReview, state: 'ready', error: undefined,
            candidates: [...(page.visualReview?.candidates ?? []), ...proposals],
          },
        } : page));
      }
      return { added, duplicates, failed };
    } finally {
      setIsReadingRegion(false);
    }
  };

  const handleOcrCropRegions = useCallback(
    async (pageNumber: number, selections: OcrSelection[], removeWatermark = false) => {
      const handle = pdfHandleRef.current;
      const targetPage = pages.find((page) => page.pageNumber === pageNumber);
      if (!handle || !targetPage) throw new Error('Abra a página antes de ler os trechos.');
      setIsReadingRegion(true);
      try {
        const recovered: { box: NormalizedBox; blocks: TextBlock[]; id: string }[] = [];
        const failed: { selection: OcrSelection; message: string }[] = [];
        let duplicates = 0;
        const suggestions: VisualCandidate[] = [];
        let textBlocks = targetPage.textBlocks;
        for (const selection of selections) {
          const { box, polygon } = selection;
          try {
            const runCrop = async (suppressWm: boolean) => {
              const rendered = await renderPdfPageForOcr(
                handle.pdfDoc, pageNumber, Math.max(360, targetDpi), true, box, polygon, false, suppressWm,
              );
              const heightPt = rendered.heightPt * (box.ymax - box.ymin) / 1000;
              const read = (segmentation: 'paragraph' | 'sparse') => recognizePage(
                rendered.dataUrl, languageMode, rendered.pixelWidth, rendered.pixelHeight,
                heightPt, resolveFontKey(fontHint), segmentation,
              );
              if (visualOcr) {
                return (await recognizeVision(rendered.dataUrl, heightPt, resolveFontKey(fontHint), languageMode, true, false, suppressWm)).blocks;
              }
              let blocks = await read('paragraph');
              if (!blocks.length) blocks = await read('sparse');
              return blocks;
            };

            let blocks = await runCrop(removeWatermark);
            if (!removeWatermark && !visualOcr && (!blocks.length || needsCropComparison(blocks))) {
              const original = blocks;
              const filtered = await runCrop(true);
              if (!original.length && !needsCropComparison(filtered)) {
                blocks = filtered;
              } else {
                const linesInPage = (entries: TextBlock[]) => entries.flatMap((entry) =>
                  (entry.lines?.length ? entry.lines : [entry]).map((line) => ({
                    ...entry, ...line, ...pageCoordinates(line, box), lines: undefined,
                    id: `recorte-${crypto.randomUUID()}`,
                  })));
                const candidates = compareWatermarkReadings(linesInPage(original), linesInPage(filtered));
                const previousCount = suggestions.length;
                for (const candidate of candidates) {
                  if (candidate.comparison && !matchesSavedText(candidate, [...textBlocks, ...suggestions])) {
                    suggestions.push({ ...candidate, comparison: { ...candidate.comparison, engine: 'tesseract' } });
                  }
                }
                if (candidates.length) {
                  if (suggestions.length === previousCount) duplicates++;
                  continue;
                }
              }
            }
            if (!blocks.length) throw new Error('Nenhum texto encontrado. Tente "Ler s/ marca d\'água" ou digite o trecho.');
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
        if (pdfHandleRef.current === handle && (recovered.length || suggestions.length)) {
          rememberPage(targetPage);
          setPages((previous) => previous.map((page) => page.pageNumber === pageNumber ? {
            ...page,
            textBlocks: recovered.reduce((blocks, entry) => mergeOcrRegion(blocks, entry.blocks, entry.box, entry.id), page.textBlocks),
            ...(recovered.length ? {
              status: 'done' as const, errorMessage: undefined,
              detectedLanguage: visualOcr ? 'Modelo visual' : languageMode === 'auto' ? 'Português + inglês' : languageMode,
              ocrEngine: visualOcr ? 'vision' as const : page.ocrEngine,
            } : {}),
            ...(suggestions.length ? { visualReview: {
              ...page.visualReview, state: 'ready' as const, error: undefined,
              candidates: [...(page.visualReview?.candidates ?? []), ...suggestions],
            } } : {}),
          } : page));
        }
        return { added: recovered.length, duplicates, failed, suggested: suggestions.length };
      } finally {
        setIsReadingRegion(false);
      }
    },
    [fontHint, languageMode, pages, rememberPage, targetDpi, visualOcr],
  );

  const handleReprocessBlock = useCallback(
    async (pageNumber: number, blockId: string, options: { engine: 'tesseract' | 'vision'; removeWatermark?: boolean }) => {
      const handle = pdfHandleRef.current;
      const targetPage = pages.find((p) => p.pageNumber === pageNumber);
      const block = targetPage?.textBlocks.find((b) => b.id === blockId);
      if (!handle || !targetPage || !block) throw new Error('Selecione um bloco válido.');
      if (options.engine === 'vision' && !visionSettings?.folder) {
        throw new Error('Escolha a pasta do modelo em Configurar IA visual.');
      }
      const paddedBox: NormalizedBox = {
        xmin: Math.max(0, block.xmin - 8),
        xmax: Math.min(1000, block.xmax + 8),
        ymin: Math.max(0, block.ymin - 6),
        ymax: Math.min(1000, block.ymax + 6),
      };
      setIsReadingRegion(true);
      try {
        const rendered = await renderPdfPageForOcr(
          handle.pdfDoc,
          pageNumber,
          Math.max(options.engine === 'vision' ? 450 : 380, targetDpi),
          true,
          paddedBox,
          undefined,
          false,
          !!options.removeWatermark,
        );
        const heightPt = rendered.heightPt * (paddedBox.ymax - paddedBox.ymin) / 1000;
        let blocks: TextBlock[];
        if (options.engine === 'vision') {
          blocks = (await recognizeVision(
            rendered.dataUrl, heightPt, resolveFontKey(fontHint), languageMode, true, false, !!options.removeWatermark,
          )).blocks;
        } else {
          const read = (segmentation: 'paragraph' | 'sparse') => recognizePage(
            rendered.dataUrl, languageMode, rendered.pixelWidth, rendered.pixelHeight,
            heightPt, resolveFontKey(fontHint), segmentation,
          );
          blocks = await read('paragraph');
          if (!blocks.length) blocks = await read('sparse');
        }
        if (!blocks.length) {
          throw new Error('Nenhum texto legível encontrado neste bloco. Tente remover marca d\'água ou ajustar a caixa.');
        }
        if (pdfHandleRef.current !== handle) throw new Error('O documento aberto mudou durante a releitura.');
        return {
          base: block,
          text: blocks.map((entry) => entry.lines?.length
            ? entry.lines.map((line) => line.text.trim()).filter(Boolean).join(' ')
            : entry.text.trim()).filter(Boolean).join('\n\n'),
        };
      } finally {
        setIsReadingRegion(false);
      }
    },
    [fontHint, languageMode, pages, targetDpi, visionSettings?.folder],
  );

  const applyBlockReread = (pageNumber: number, base: TextBlock, text: string) => {
    const page = pages.find((entry) => entry.pageNumber === pageNumber);
    if (!page?.textBlocks.includes(base)) return false;
    rememberPage(page);
    setPages((previous) => previous.map((entry) => entry.pageNumber === pageNumber ? {
      ...entry,
      textBlocks: applyBlockTextReread(entry.textBlocks, base, text),
    } : entry));
    return true;
  };

  const handleReviewSinglePageWithAi = useCallback(
    async (pageNumber: number, removeWatermark = false) => {
      const handle = pdfHandleRef.current;
      const targetPage = pages.find((p) => p.pageNumber === pageNumber);
      if (!handle || !targetPage || !visionSettings?.folder) {
        throw new Error('Escolha a pasta do modelo em Configurar IA visual.');
      }
      setReviewingVisual(true);
      try {
        const candidates = await readVisualArea(handle.pdfDoc, pageNumber, undefined, removeWatermark);
        if (pdfHandleRef.current !== handle) return;
        rememberPage(targetPage);
        setPages((previous) => previous.map((item) => item.pageNumber === pageNumber ? {
          ...item,
          visualReview: {
            state: 'ready',
            reason: removeWatermark ? 'Leitura direta desta página com IA (anti-marca d\'água)' : 'Leitura direta desta página com IA',
            candidates,
            error: undefined,
          },
        } : item));
      } catch (error) {
        if (pdfHandleRef.current === handle) {
          setPages((previous) => previous.map((item) => item.pageNumber === pageNumber ? {
            ...item,
            visualReview: { ...item.visualReview, state: 'error', error: error instanceof Error ? error.message : 'Falha na leitura por IA.' },
          } : item));
        }
        throw error;
      } finally {
        setReviewingVisual(false);
      }
    },
    [pages, readVisualArea, rememberPage, visionSettings?.folder],
  );

  const markImagePage = (pageNumber: number) => {
    rememberPage(pages.find((page) => page.pageNumber === pageNumber));
    setPages((previous) => previous.map((page) => page.pageNumber === pageNumber
      ? { ...page, status: 'image', imageTextLayer: false, errorMessage: undefined }
      : page));
    setPageActions(null);
    setQueueError(null);
  };

  const toggleExcludePage = (pageNumber: number) => {
    const target = pages.find((page) => page.pageNumber === pageNumber);
    if (!target || busy) return;
    rememberPage(target);
    setPages((previous) => previous.map((page) => page.pageNumber === pageNumber
      ? { ...page, excluded: page.excluded ? undefined : true }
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

  const toggleOcrDiagnostics = () => {
    if (diagnosticRef.current?.collecting) {
      diagnosticRef.current.collecting = false;
      setDiagnosing(false);
      return;
    }
    diagnosticRef.current = { collecting: true, startedAt: performance.now(), samples: [] };
    setDiagnosing(true);
    setDiagnosticCount(0);
    setDiagnosticError('');
  };

  const exportOcrDiagnostics = async () => {
    const diagnostic = diagnosticRef.current;
    if (!docMeta || !diagnostic?.samples.length) return;
    setDiagnosticError('');
    const report = formatOcrDiagnostics(diagnostic.samples, {
      version: appVersion,
      platform: navigator.platform,
      logicalProcessors: navigator.hardwareConcurrency,
      pageCount: docMeta.totalPages,
      fileSizeBytes: docMeta.fileSizeBytes,
    });
    try {
      await triggerDownload(new Blob([report], { type: 'text/plain;charset=utf-8' }), 'LeitorOCR-diagnostico-ocr.txt');
    } catch {
      setDiagnosticError('Não foi possível salvar o diagnóstico.');
    }
  };

  const handleExportPdf = async (mode: ExportMode) => {
    const handle = pdfHandleRef.current;
    if (!handle || !docMeta) return;
    setExportError(null);
    setIsExporting(true);
    const exportTotal = Math.max(1, pages.filter((p) => !p.excluded).length);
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
      .filter((p) => !p.excluded)
      .map(
        (p) =>
          `=== Página ${p.pageNumber} ===\n\n${p.status === 'image' ? ['[Página com imagem]', ...(p.imageTextLayer ? p.textBlocks.map((block) => block.text) : [])].join('\n\n') : p.status === 'done' ? p.textBlocks.map((b) => b.text).join('\n\n') : '[OCR pendente ou com falha]'}`,
      )
      .join('\n\n\n');

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    try {
      await triggerDownload(blob, `${docMeta.fileName.replace(/\.pdf$/i, '')}_texto_extraido.txt`);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Não foi possível salvar o texto.');
    }
  };

  const completedPagesCount = pages.filter((p) => !p.excluded && p.status === 'done').length;
  const excludedPagesCount = pages.filter((p) => p.excluded).length;
  const hasExportablePages = completedPagesCount > 0 || pages.some((page) => !page.excluded && page.status === 'image');
  const selectPage = (page: number) => {
    setSelectedPageNum(page);
    if (window.matchMedia('(max-width: 1023px)').matches) inspectorRef.current?.scrollIntoView();
  };
  const busy = translationWorking || reviewingVisual || configuringVision || isReadingRegion || isOpeningPdf || isExporting || isRunning || pages.some((page) => page.status === 'processing');
  const canStartPending = isPaused && (backgroundAvailable || pendingQueueRef.current.length > 0) ||
    pages.some((page) => !page.excluded && page.status === 'pending' && page.pageNumber >= rangeStart && page.pageNumber <= rangeEnd);

  const undoReview = () => {
    if (busy) return;
    const snapshot = takeUndo();
    if (!snapshot) return;
    setPages((previous) => previous.map((page) => page.pageNumber === snapshot.pageNumber
      ? { ...page, ...snapshot, errorMessage: snapshot.errorMessage, imageTextLayer: snapshot.imageTextLayer, ocrEngine: snapshot.ocrEngine, visualReview: snapshot.visualReview, aiTriageHash: snapshot.aiTriageHash, excluded: snapshot.excluded } : page));
    setQueueError(null);
    setOnlyErrors(false);
    selectPage(snapshot.pageNumber);
  };
  const timingLabel = nativeTiming && [
    nativeTiming.copyMs !== undefined ? `Cópia inicial: ${(nativeTiming.copyMs / 1000).toFixed(1)} s` : null,
    nativeTiming.pageMs !== undefined ? `Média de processamento: ${(nativeTiming.pageMs / 1000).toFixed(1)} s por página` : null,
  ].filter(Boolean).join(' · ');
  const activePage = pages.find((p) => p.pageNumber === selectedPageNum) ?? null;
  const markedVisualPages = isDesktop ? pages.filter(({ excluded, visualReview }) =>
    !excluded && (visualReview?.state === 'marked' || visualReview?.state === 'error')) : [];

  const toggleVisualReview = (page: PageOcrResult) => {
    rememberPage(page);
    setPages((previous) => previous.map((item) => item.pageNumber === page.pageNumber
      ? { ...item, visualReview: item.visualReview ? undefined : { state: 'marked' } } : item));
    setPageActions(null);
  };

  const triagePages = async () => {
    const handle = pdfHandleRef.current;
    if (!handle || busy || !visionSettings?.folder) return;
    const candidates = pages.filter((page) => !page.excluded && page.status === 'done' && !page.visualReview &&
      page.textBlocks.some(({ text }) => text.trim()));
    if (!candidates.length) return;
    pauseRequestedRef.current = false;
    setReviewingVisual(true);
    setTriageNotice('');
    let done = 0;
    let marked = 0;
    let checked = 0;
    let failed = 0;
    let firstError = '';
    setTriage({ done, total: candidates.length, marked });
    try {
      for (const page of candidates) {
        if (pauseRequestedRef.current || pdfHandleRef.current !== handle) break;
        const original = page.textBlocks.map(({ text }) => text.trim()).filter(Boolean).join('\n\n');
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('recorte-v1\n' + original));
        const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        if (page.aiTriageHash !== hash) {
          try {
            const excerpts = original.match(/[^]{1,2000}(?:\s|$)|[^]{1,2000}/gu) ?? [];
            const findings: { reason: string; box?: NormalizedBox }[] = [];
            for (const excerpt of excerpts) {
              const { reason, quote } = await askLocalAi('triage', excerpt);
              if (pdfHandleRef.current !== handle) return;
              if (reason) findings.push({ reason, box: locateVisualIssue(page.textBlocks, quote) });
            }
            let visualReview: PageOcrResult['visualReview'];
            if (findings.length) {
              const reason = [...new Set(findings.map((finding) => finding.reason))].join(' · ');
              const boxes = [...new Map(findings.flatMap(({ box }) => box ? [[JSON.stringify(box), box]] as const : [])).values()];
              const areas = findings.some((finding) => !finding.box) ? [undefined] : boxes.map((box) => ({ box }));
              const lines: TextBlock[] = [];
              let error: string | undefined;
              for (const area of areas) {
                try {
                  const results = await readVisualArea(handle.pdfDoc, page.pageNumber, area);
                  if (!results.length) throw new Error('A IA não encontrou linhas legíveis na imagem.');
                  for (const result of results) {
                    if (!compareVisualLine(result, lines).same) lines.push(result);
                  }
                } catch (err) {
                  error ||= err instanceof Error ? err.message : 'Falha na releitura da imagem.';
                }
                if (pdfHandleRef.current !== handle) return;
              }
              visualReview = { state: lines.length ? 'ready' : 'error', reason, candidates: lines, error };
              marked++;
            }
            if (pdfHandleRef.current !== handle) return;
            setPages((previous) => previous.map((item) => item.pageNumber === page.pageNumber &&
              item.textBlocks === page.textBlocks && !item.visualReview
              ? { ...item, aiTriageHash: hash, visualReview } : item));
            checked++;
          } catch (error) {
            failed++;
            firstError ||= error instanceof Error ? error.message : 'Tente novamente.';
          }
        }
        setTriage({ done: ++done, total: candidates.length, marked });
      }
      if (pdfHandleRef.current === handle) {
        setTriageNotice(`${checked} páginas verificadas agora · ${marked} marcadas pela IA.` +
          (failed ? ` ${failed} com falha. ${firstError}` : '') +
          (pauseRequestedRef.current ? ' Triagem pausada.' : ''));
      }
    } finally {
      setReviewingVisual(false);
      setTriage(undefined);
    }
  };

  const runVisualReview = async () => {
    const handle = pdfHandleRef.current;
    if (!handle || !visionSettings?.folder || busy || !markedVisualPages.length) return;
    pauseRequestedRef.current = false;
    setReviewingVisual(true);
    try {
      for (const page of markedVisualPages) {
        if (pauseRequestedRef.current || pdfHandleRef.current !== handle) break;
        try {
          const candidates = await readVisualArea(handle.pdfDoc, page.pageNumber);
          if (pdfHandleRef.current !== handle) break;
          setPages((previous) => previous.map((item) => item.pageNumber === page.pageNumber
            ? { ...item, visualReview: { ...item.visualReview, state: 'ready', candidates, error: undefined } } : item));
        } catch (error) {
          if (pdfHandleRef.current !== handle) break;
          setPages((previous) => previous.map((item) => item.pageNumber === page.pageNumber
            ? { ...item, visualReview: { ...item.visualReview, state: 'error', error: error instanceof Error ? error.message : 'Falha na revisão visual.' } } : item));
        }
      }
    } finally {
      setReviewingVisual(false);
    }
  };

  const decideVisualLine = (page: PageOcrResult, candidate: VisualCandidate, action: 'apply' | 'apply-original' | 'dismiss') => {
    if (busy || !page.visualReview?.candidates) return;
    rememberPage(page);
    const { comparison, ...line } = candidate;
    const text = action === 'apply-original' ? comparison?.originalText ?? line.text : line.text;
    const chosen = { ...line, text };
    const added = { ...chosen, id: `revisao-${crypto.randomUUID()}` };
    setPages((previous) => previous.map((item) => {
      if (item.pageNumber !== page.pageNumber || item.visualReview?.state !== 'ready') return item;
      const visualReview = { ...item.visualReview, candidates: item.visualReview.candidates?.filter(({ id }) => id !== candidate.id) };
      if (action === 'dismiss') return { ...item, visualReview };
      const { same, match } = compareVisualLine(chosen, item.textBlocks);
      if (same) return { ...item, visualReview };
      const textBlocks = match
        ? item.textBlocks.map((block) => {
          if (block.id !== match.block.id) return block;
          if (match.lineIndex === undefined) return { ...block, text: chosen.text, formats: formatsAfterEdit(block, chosen.text), lines: undefined };
          const lines = block.lines?.map((line, index) => index === match.lineIndex ? { ...line, text: chosen.text } : line);
          const text = lines?.map(({ text }) => text).join(' ') ?? block.text;
          return { ...block, lines, text, formats: formatsAfterEdit(block, text) };
        })
        : insertBlocksInReadingOrder(item.textBlocks, [added]);
      return { ...item, textBlocks, visualReview, status: 'done', imageTextLayer: false, errorMessage: undefined };
    }));
  };

  const translationOpen = isDesktop && !!documentId && translationDocument === documentId;
  const reviewPages = translationOpen ? pages : pages.filter((page) => (!onlyErrors || (!page.excluded && page.status === 'error')) &&
    (!onlyAiReview || (!page.excluded && !!page.visualReview)));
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
                  ? `${docMeta.fileName} · ${completedPagesCount} de ${docMeta.totalPages} páginas com OCR${excludedPagesCount > 0 ? ` · ${excludedPagesCount} ${excludedPagesCount === 1 ? 'excluída' : 'excluídas'} da exportação` : '. O PDF mantém todas as páginas.'}`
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

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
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

              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5">
                <div className="space-y-2">
                  <h2 className="text-base font-semibold text-slate-900">
                    PDF reconstruído · colunas e editor
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Gera páginas limpas com tipografia vetorial, colunas reorganizadas e desenhos preservados.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!hasExportablePages || isExporting}
                  onClick={() => void handleExportPdf('reconstructed')}
                  className="w-full min-h-[44px] py-2.5 px-4 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2"
                >
                  {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  Baixar PDF reconstruído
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
                    {formatBytes(docMeta.fileSizeBytes)} · {docMeta.totalPages} págs. · {completedPagesCount} OCR{excludedPagesCount > 0 ? ` · ${excludedPagesCount} excl.` : ''}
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

              {isDesktop && <div className="space-y-2 rounded-lg border border-slate-200 p-2.5 text-xs">
                <label className="flex items-center justify-between gap-2 font-medium">
                  Motor de leitura
                  <select value={ocrEngine} disabled={busy || configuringVision} onChange={(event) => {
                    const engine = event.target.value;
                    setOcrEngine(engine);
                    if (engine === 'classic') void window.leitorocrVision?.stop();
                  }} className="min-h-9 rounded border border-slate-200 px-2">
                    <option value="classic">Tesseract</option>
                    <option value="vision">IA visual local (leitura direta)</option>
                  </select>
                </label>
                <details>
                  <summary className="cursor-pointer font-medium">Configurar IA visual</summary>
                  <div className="mt-2 space-y-2">
                  <button type="button" disabled={busy} onClick={() => void configureVision()}
                    className="min-h-9 rounded border border-slate-200 px-2 font-medium disabled:opacity-50">
                    Escolher pasta do modelo
                  </button>
                  <p title={visionSettings?.folder} className="truncate text-slate-600">
                    {visionSettings?.folder || 'Adicione o modelo GGUF e o mmproj na mesma pasta.'}
                  </p>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={!!visionSettings?.cpu} disabled={busy || configuringVision}
                      onChange={(event) => void configureVision(event.currentTarget.checked)} />
                    Usar apenas o processador
                  </label>
                  {visionError && <p role="alert" className="break-words text-red-700">{visionError}</p>}
                  </div>
                </details>
              </div>}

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
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={boostContrast} disabled={busy} onChange={(event) => setBoostContrast(event.target.checked)} />
                  Reforçar contraste
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={suppressBackground} disabled={busy} onChange={(event) => setSuppressBackground(event.target.checked)} />
                  Atenuar marca d&rsquo;água
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">Resolução</span>
                    <select
                      value={targetDpi}
                      disabled={busy}
                      onChange={(e) => setTargetDpi(Number(e.target.value))}
                      className="w-full h-9 px-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-mono tabular-nums"
                    >
                      <option value={180}>180 DPI</option>
                      <option value={200}>200 DPI</option>
                      <option value={250}>250 DPI</option>
                      <option value={300}>300 DPI</option>
                      <option value={360}>360 DPI</option>
                      <option value={450}>450 DPI</option>
                      <option value={600}>600 DPI</option>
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

                  {isDesktop && !visualOcr && (
                    <label className="flex items-center justify-between gap-2 text-xs font-medium text-slate-700">
                      Páginas em paralelo
                      <select value={ocrWorkers} disabled={busy}
                        onChange={(event) => setOcrWorkers(Number(event.target.value))}
                        className="h-9 rounded-lg border border-slate-200 bg-white px-2 disabled:opacity-50">
                        {ocrWorkerOptions.map((count) => (
                          <option key={count} value={count}>{count} {count === 1 ? 'página' : 'páginas'}</option>
                        ))}
                      </select>
                    </label>
                  )}

                  {!isRunning ? (
                    <button
                      type="button"
                      disabled={busy || !canStartPending}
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

                  {isDesktop && !translationOpen && (
                    <div className="space-y-1 text-xs">
                      <button type="button" disabled={busy || !visionSettings?.folder ||
                        !pages.some((page) => !page.excluded && page.status === 'done' && !page.visualReview && page.textBlocks.some(({ text }) => text.trim()))}
                        onClick={() => void triagePages()}
                        className="min-h-9 w-full rounded border border-blue-300 px-2 text-blue-900 disabled:opacity-50">
                        Buscar e revisar problemas com IA
                      </button>
                      {triage ? <p role="status">Triagem · {triage.done} de {triage.total} páginas · {triage.marked} marcadas</p> :
                        triageNotice && <p role="status">{triageNotice}</p>}
                    </div>
                  )}

                  {isDesktop && !translationOpen && (reviewingVisual || markedVisualPages.length > 0) && (
                    <div className="space-y-1 text-xs">
                      {reviewingVisual ? (
                        <button type="button" onClick={() => { pauseRequestedRef.current = true; }}
                          className="min-h-9 w-full rounded border border-blue-300 bg-blue-50 px-2 text-blue-900">
                          {triage ? 'Pausar triagem depois desta página' : 'Pausar revisão depois desta página'}
                        </button>
                      ) : (
                        <button type="button" disabled={busy || !visionSettings?.folder} onClick={() => void runVisualReview()}
                          className="min-h-9 w-full rounded border border-blue-300 bg-blue-50 px-2 text-blue-900 disabled:opacity-50">
                          Revisar marcadas com IA ({markedVisualPages.length})
                        </button>
                      )}
                      {!visionSettings?.folder && <p className="text-slate-600">Escolha a pasta em Configurar IA visual.</p>}
                    </div>
                  )}

                  <section aria-label="Lista de páginas" className="overflow-hidden rounded-lg border border-slate-200">
                    <form className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs" onSubmit={(event) => {
                      event.preventDefault();
                      const page = pageJumpRef.current?.valueAsNumber;
                      if (page && page >= 1 && page <= docMeta.totalPages) selectPage(page);
                    }}>
                      <input ref={pageJumpRef} type="number" min={1} max={docMeta.totalPages} required
                        aria-label="Número da página" placeholder="Página" className="w-20 rounded border px-2 py-1.5" />
                      <button className="rounded bg-slate-100 px-2 py-1.5">Ir</button>
                      <label className="ml-auto flex items-center gap-1.5">
                        <input type="checkbox" checked={onlyErrors} onChange={(event) => {
                          setOnlyErrors(event.target.checked);
                          if (event.target.checked) setOnlyAiReview(false);
                        }} />
                        Só erros
                      </label>
                      {isDesktop && !translationOpen && <label className="flex items-center gap-1.5">
                        <input type="checkbox" checked={onlyAiReview} onChange={(event) => {
                          setOnlyAiReview(event.target.checked);
                          if (event.target.checked) setOnlyErrors(false);
                        }} />
                        Só revisão por IA
                      </label>}
                    </form>
                    {/* Compact Page Queue Table */}
                    <div className="max-h-48 lg:max-h-72 overflow-y-auto divide-y divide-slate-100">
                      {reviewPages.map((p) => {
                        const isSelected = p.pageNumber === selectedPageNum;
                        const status = p.excluded ? 'Excluída' : { done: 'Concluída', processing: 'Lendo…', error: 'Erro', pending: 'Na fila', image: 'Imagem' }[p.status];
                        const expanded = pageActions === p.pageNumber;
                        const retry = (heavy: boolean) => {
                          setPageActions(null);
                          if (!busy) runReviewOcr(p.pageNumber, heavy);
                        };
                        return (
                          <div key={p.pageNumber} className={isSelected ? 'bg-blue-50/70' : p.excluded ? 'bg-slate-50/70' : ''}>
                            <div className="flex items-center">
                              <button type="button" onClick={() => selectPage(p.pageNumber)}
                                className={`min-h-11 flex-1 px-3 text-left text-xs font-medium hover:bg-slate-50 ${p.excluded ? 'text-slate-400 line-through' : ''}`}>
                                Pág. {String(p.pageNumber).padStart(3, '0')}
                              </button>
                              <button type="button" aria-expanded={expanded}
                                aria-label={`${status} · ações da página ${p.pageNumber}`}
                                onClick={() => setPageActions(expanded ? null : p.pageNumber)}
                                className={`flex min-h-11 items-center gap-1.5 px-3 text-xs ${p.excluded ? 'text-slate-400' : p.status === 'error' ? 'text-red-700' : 'text-slate-600'}`}>
                                {!p.excluded && p.status === 'error' && <AlertCircle className="h-4 w-4" />}
                                {!p.excluded && p.status === 'image' && <ImageIcon className="h-4 w-4 text-blue-700" />}
                                {!p.excluded && p.status === 'done' && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                                {!p.excluded && p.status === 'processing' && <Loader2 className="h-4 w-4 animate-spin" />}
                                {status}
                                {isDesktop && !p.excluded && p.visualReview && <Sparkles className="h-3.5 w-3.5 text-blue-700"
                                  aria-label={p.visualReview.state === 'ready' ? 'Revisão visual pronta' : 'Marcada para revisão visual'} />}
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
                                {isDesktop && <button type="button" disabled={busy} onClick={() => toggleVisualReview(p)}
                                  className="flex min-h-10 items-center gap-2 rounded bg-blue-50 px-2 text-left disabled:opacity-50">
                                  <Sparkles className="h-4 w-4" /> {p.visualReview ? 'Remover marca de revisão visual' : 'Marcar para revisão visual'}
                                </button>}
                                {p.status !== 'image' && (
                                  <button type="button" disabled={busy} onClick={() => markImagePage(p.pageNumber)}
                                    className="flex min-h-10 items-center gap-2 rounded bg-slate-100 px-2 text-left disabled:opacity-50">
                                    <ImageIcon className="h-4 w-4" /> Marcar página {p.pageNumber} como imagem
                                  </button>
                                )}
                                <button type="button" disabled={busy} onClick={() => toggleExcludePage(p.pageNumber)}
                                  className={`flex min-h-10 items-center gap-2 rounded px-2 text-left disabled:opacity-50 ${
                                    p.excluded ? 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100' : 'bg-slate-50 text-slate-700 hover:bg-red-50 hover:text-red-700'
                                  }`}>
                                  {p.excluded ? <RotateCcw className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
                                  {p.excluded ? `Restaurar página ${p.pageNumber}` : `Excluir página ${p.pageNumber} do PDF`}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {isDesktop && (
                    <details className="rounded-lg border border-slate-200 p-2.5 text-xs">
                      <summary className="cursor-pointer font-medium text-slate-900">
                        Diagnóstico do OCR{diagnosing ? ' · coletando' : diagnosticCount ? ` · ${diagnosticCount} tentativas` : ''}
                      </summary>
                      <div className="mt-2 space-y-2">
                        <p className="text-slate-600">
                          Inicie a coleta e processe algumas páginas. O relatório registra tempos e configurações.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" disabled={busy} onClick={toggleOcrDiagnostics}
                            className="min-h-10 rounded-lg border px-2 font-medium disabled:opacity-40">
                            {diagnosing ? 'Encerrar diagnóstico' : diagnosticCount ? 'Iniciar novo diagnóstico' : 'Iniciar diagnóstico'}
                          </button>
                          <button type="button" disabled={busy || !diagnosticCount} onClick={() => void exportOcrDiagnostics()}
                            className="min-h-10 rounded-lg border px-2 font-medium disabled:opacity-40">
                            Exportar diagnóstico TXT
                          </button>
                        </div>
                        {(diagnosing || diagnosticCount > 0) && (
                          <p role="status" className="text-slate-600">
                            {diagnosing ? 'Coletando' : 'Coleta encerrada'} · {diagnosticCount} tentativas registradas
                          </p>
                        )}
                        {diagnosticError && <p role="alert" className="text-red-700">{diagnosticError}</p>}
                      </div>
                    </details>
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

              {pages.some((p) => !p.excluded && p.status === 'error') && !isRunning && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRetryErrors()}
                  className="w-full min-h-[40px] px-3 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 transition-colors"
                >
                  Reprocessar Páginas com Erro ({pages.filter((p) => !p.excluded && p.status === 'error').length})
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
              translationOpen && documentId && docMeta ? (
                <TranslationEditor
                  key={documentId}
                  documentId={documentId}
                  page={activePage}
                  pages={pages}
                  previousPage={previousPage}
                  nextPage={nextPage}
                  busy={busy && !translationWorking}
                  onWorking={setTranslationWorking}
                  aiAvailable={!!visionSettings?.folder}
                  onSelectPage={selectPage}
                  onExit={() => setTranslationDocument(null)}
                  onDownloadText={(text) => triggerDownload(
                    new Blob([text], { type: 'text/plain;charset=utf-8' }),
                    `${docMeta.fileName.replace(/\.pdf$/i, '')}_traduzido_pt-BR.txt`,
                  )}
                  onDownloadPdf={async (translatedPages) => {
                    const handle = pdfHandleRef.current;
                    if (!handle) return;
                    setIsExporting(true);
                    try {
                      const pdf = await buildFaithfulPdf({
                        pdfProxy: handle.pdfDoc,
                        pages: translatedPages,
                        mode: 'reconstructed',
                        globalFontOverride: 'auto',
                      });
                      await triggerDownload(new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
                        `${docMeta.fileName.replace(/\.pdf$/i, '')}_traduzido_pt-BR.pdf`);
                    } finally {
                      setIsExporting(false);
                    }
                  }}
                />
              ) : (
                <>
                {activePage.visualReview && <details
                  className="shrink-0 border-b border-blue-200 bg-blue-50 px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-semibold text-blue-900">
                    Revisão visual · {activePage.visualReview.state === 'ready' ? 'Conferir sugestões'
                      : activePage.visualReview.state === 'error' ? 'Falha na leitura' : 'Marcada'}
                  </summary>
                  {activePage.visualReview.reason && <p className="mt-2 break-words">Motivo sugerido pela IA · {activePage.visualReview.reason}</p>}
                  {activePage.visualReview.error && <p role="alert" className="mt-2 break-words text-red-700">{activePage.visualReview.error}</p>}
                  {activePage.visualReview.state === 'ready' && (() => {
                    const suggestions = (activePage.visualReview.candidates ?? [])
                      .filter((candidate) => !matchesSavedText(candidate, activePage.textBlocks))
                      .map((candidate) => ({ candidate, ...compareVisualLine(candidate, activePage.textBlocks) }));
                    return suggestions.length ? (
                      <ul className="mt-2 max-h-52 space-y-2 overflow-y-auto">
                        {suggestions.map(({ candidate, match, same }) => (
                          <li key={candidate.id} className="space-y-1 rounded border border-blue-100 bg-white p-2">
                            <p className="break-words"><b>OCR</b> {match?.text ?? (same ? candidate.text : 'Sem linha correspondente')}</p>
                            <p className="break-words"><b>
                              {candidate.comparison?.engine === 'tesseract' ? 'Tesseract' : 'IA'}
                              {candidate.comparison?.source === 'both' ? ' · as duas leituras coincidem'
                                : candidate.comparison?.source === 'original' ? ' · imagem original'
                                : candidate.comparison?.source === 'filtered' ? ' · fundo atenuado' : ''}
                            </b> {candidate.text}</p>
                            {candidate.comparison?.originalText && <p className="break-words">
                              <b>{candidate.comparison.engine === 'tesseract' ? 'Tesseract' : 'IA'} · imagem original</b> {candidate.comparison.originalText}
                            </p>}
                            <div className="flex flex-wrap gap-2">
                              <button type="button" disabled={busy} onClick={() => decideVisualLine(activePage, candidate, 'apply')}
                                className="min-h-8 rounded border px-2">{candidate.comparison?.originalText ? 'Usar leitura com fundo atenuado' : match ? 'Aplicar correção' : 'Inserir linha'}</button>
                              {candidate.comparison?.originalText && <button type="button" disabled={busy}
                                onClick={() => decideVisualLine(activePage, candidate, 'apply-original')}
                                className="min-h-8 rounded border px-2">Usar leitura original</button>}
                              <button type="button" disabled={busy} onClick={() => decideVisualLine(activePage, candidate, 'dismiss')}
                                className="min-h-8 rounded border px-2">Descartar</button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="mt-2">Sem sugestões pendentes. Confira a imagem se o problema ainda estiver visível.</p>;
                  })()}
                </details>}
                <PageInspector
                  key={activePage.pageNumber}
                  headerAction={isDesktop && documentId && completedPagesCount > 0 && (
                    <button type="button" disabled={busy} onClick={() => {
                      setOnlyErrors(false);
                      setTranslationDocument(documentId);
                    }} className="min-h-9 rounded-lg bg-blue-700 px-3 text-xs font-medium text-white disabled:opacity-40">
                      Edição em português
                    </button>
                  )}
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
                  onMarkImagePage={markImagePage}
                  onToggleReview={isDesktop ? () => toggleVisualReview(activePage) : undefined}
                  onReadVisualRegions={isDesktop && visionSettings?.folder ? reviewSelectedRegions : undefined}
                  onReviewPageWithAi={isDesktop && visionSettings?.folder ? handleReviewSinglePageWithAi : undefined}
                  onReprocessBlock={handleReprocessBlock}
                  onApplyBlockReread={applyBlockReread}
                  aiAvailable={isDesktop && !!visionSettings?.folder}
                  onAddIllustration={handleAddIllustration}
                  onDeleteIllustration={handleDeleteIllustration}
                  onOcrCropRegions={handleOcrCropRegions}
                  undoCount={undoCount}
                  onUndo={undoReview}
                  onEndTextEdit={endTextEdit}
                  onStartPendingOcr={canStartPending ? () => void handleStartOcr() : undefined}
                  onReprocessPage={runReviewOcr}
                  onHeavyReprocessPage={(pNum) => runReviewOcr(pNum, true)}
                  onToggleExcludePage={toggleExcludePage}
                />
                </>
              )
            )}
          </section>
        </main>
      )}
    </div>
  );
}
