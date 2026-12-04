import { useEffect, useRef, useState } from 'react';
import { PageInspector } from './PageInspector';
import { useUndoHistory } from '../lib/useUndoHistory';
import { readTranslation, saveTranslation } from '../lib/ocrProgress';
import { createTranslator, translationBlocks, type TranslationPage } from '../lib/translation';
import type { PageOcrResult, TextBlock } from '../types/ocr';

interface Props {
  documentId: string;
  pages: PageOcrResult[];
  page: PageOcrResult;
  previousPage?: number;
  nextPage?: number;
  busy: boolean;
  onSelectPage: (pageNumber: number) => void;
  onExit: () => void;
  onDownloadText: (text: string) => Promise<void>;
  onDownloadPdf: (pages: PageOcrResult[]) => Promise<void>;
}

const buttonClass = 'min-h-10 rounded-lg border border-slate-200 px-3 text-xs font-medium hover:bg-slate-50 disabled:opacity-40';

export function TranslationEditor({
  documentId, pages, page, previousPage, nextPage, busy, onSelectPage, onExit, onDownloadText, onDownloadPdf,
}: Props) {
  const [edition, setEdition] = useState<Map<number, TranslationPage>>();
  const undoHistory = useUndoHistory<{ number: number; edition: TranslationPage }>();
  const latestEdition = useRef(new Map<number, TranslationPage>());
  const translator = useRef<ReturnType<typeof createTranslator> | null>(null);
  const currentPages = useRef(pages);
  currentPages.current = pages;
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true;
    readTranslation(documentId).then((stored) => {
      if (!alive) return;
      latestEdition.current = stored;
      setEdition(stored);
    }).catch(() => {
      if (alive) setError('Não foi possível abrir a edição em português salva.');
    });
    return () => {
      alive = false;
      translator.current?.close();
      translator.current = null;
    };
  }, [documentId]);

  const blocksFor = (source: PageOcrResult) =>
    translationBlocks(source.textBlocks, latestEdition.current.get(source.pageNumber));
  const blocks = translationBlocks(page.textBlocks, edition?.get(page.pageNumber));
  const sources = Object.fromEntries(page.textBlocks.map(({ id, text }) => [id, text]));
  const changed = new Set(blocks.filter(({ id }) => {
    const previousSource = edition?.get(page.pageNumber)?.sources[id];
    return previousSource !== undefined && previousSource !== sources[id];
  }).map(({ id }) => id));

  const persistEdition = async (number: number, updated: TranslationPage) => {
    latestEdition.current = new Map(latestEdition.current).set(number, updated);
    setEdition(latestEdition.current);
    await saveTranslation(documentId, number, updated);
  };

  const writePage = async (source: PageOcrResult, blocks: TextBlock[], confirmed?: string) => {
    const previous = latestEdition.current.get(source.pageNumber);
    const sourceText = confirmed ? source.textBlocks.find(({ id }) => id === confirmed)?.text : undefined;
    const updated = {
      blocks,
      sources: confirmed && sourceText !== undefined
        ? { ...previous?.sources, [confirmed]: sourceText }
        : previous?.sources ?? {},
    };
    await persistEdition(source.pageNumber, updated);
  };

  const writeManual = (updated: TextBlock[], confirmed?: string, group?: string) => {
    undoHistory.record({
      number: page.pageNumber,
      edition: latestEdition.current.get(page.pageNumber) ?? { blocks: [], sources: {} },
    }, group);
    void writePage(page, updated, confirmed).catch(() => setError('Não foi possível salvar a alteração em português.'));
  };

  async function runTranslation(batch: PageOcrResult[]) {
    if (translator.current || !edition) return;
    const pending = batch.flatMap((source) => {
      if (source.status !== 'done') return [];
      const translated = new Map(blocksFor(source).map(({ id, text }) => [id, text]));
      return source.textBlocks.filter(({ id, text }) => text.trim() && !translated.get(id)?.trim())
        .map((block) => ({ pageNumber: source.pageNumber, block }));
    });
    if (!pending.length) return;
    setError('');
    setNotice('');
    setProgress({ done: 0, total: pending.length });

    let engine: ReturnType<typeof createTranslator> | undefined;
    try {
      engine = createTranslator();
      translator.current = engine;
      for (const [index, { pageNumber, block }] of pending.entries()) {
        if (translator.current !== engine) break;
        const text = await engine.translate(block.text);
        const source = currentPages.current.find((entry) => entry.pageNumber === pageNumber);
        if (translator.current !== engine) break;
        if (source?.textBlocks.some((entry) => entry.id === block.id && entry.text === block.text)) {
          const current = blocksFor(source);
          if (current.some((entry) => entry.id === block.id && !entry.text.trim())) {
            undoHistory.clear();
            await writePage(source, current.map((entry) => entry.id === block.id ? { ...entry, text } : entry), block.id);
          }
        }
        if (translator.current === engine) setProgress({ done: index + 1, total: pending.length });
      }
    } catch (err) {
      if (!engine || translator.current === engine) {
        setError(`A tradução parou. ${err instanceof Error ? err.message : 'Tente novamente.'}`);
      }
    } finally {
      if (translator.current === engine || !engine) {
        engine?.close();
        translator.current = null;
        setProgress(null);
      }
    }
  }

  function pause() {
    const engine = translator.current;
    translator.current = null;
    engine?.close();
    setProgress(null);
    setNotice('Tradução pausada. Use os botões de tradução para continuar dos blocos vazios.');
  }

  const countPending = (source: PageOcrResult) => {
    if (source.status !== 'done') return 0;
    const translated = new Map((edition?.get(source.pageNumber)?.blocks ?? []).map(({ id, text }) => [id, text]));
    return source.textBlocks.filter(({ id, text }) => text.trim() && !translated.get(id)?.trim()).length;
  };
  const pendingHere = countPending(page);
  const pendingBook = pages.reduce((total, source) => total + countPending(source), 0);
  const hasTranslation = edition && pages.some((source) => source.status === 'done' &&
    source.textBlocks.some(({ id }) => edition.get(source.pageNumber)?.blocks.some((entry) => entry.id === id && entry.text.trim())));
  const readyPages = pages.filter((source) => source.status === 'done' && source.textBlocks.some(({ text }) => text.trim()) &&
    !countPending(source));
  const hasPdf = readyPages.length > 0;

  async function download(kind: 'txt' | 'pdf') {
    setError('');
    setExporting(true);
    try {
      if (kind === 'pdf') {
        const complete = new Set(readyPages.map(({ pageNumber }) => pageNumber));
        await onDownloadPdf(pages.filter((source) => source.status === 'image' || complete.has(source.pageNumber))
          .map((source) => ({ ...source, textBlocks: blocksFor(source).filter(({ text }) => text.trim()) })));
      } else {
        await onDownloadText(pages.map((source) => {
          const texts = source.status === 'image' ? ['[Página com imagem]']
            : source.status !== 'done' ? ['[OCR pendente ou com falha]']
            : blocksFor(source).map(({ text }) => text.trim() || '[Tradução pendente]');
          return `=== Página ${source.pageNumber} ===\n\n${texts.join('\n\n')}`;
        }).join('\n\n\n'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível exportar a edição em português.');
    } finally {
      setExporting(false);
    }
  }

  if (!edition) return <div className="space-y-2 p-4">
    <button type="button" className={buttonClass} onClick={onExit}>Voltar ao OCR original</button>
    <p role={error ? 'alert' : 'status'}>{error || 'Carregando edição em português…'}</p>
  </div>;

  return <PageInspector
    key={page.pageNumber}
    page={{ ...page, textBlocks: blocks }}
    viewMode="split"
    setViewMode={() => {}}
    previousPage={previousPage}
    nextPage={nextPage}
    errorsOnly={false}
    onSelectPage={onSelectPage}
    queueBusy={busy || exporting}
    globalFontOverride="auto"
    undoCount={progress ? 0 : undoHistory.count}
    onUndo={() => {
      if (progress) return;
      const previous = undoHistory.take();
      if (!previous) return;
      void persistEdition(previous.number, previous.edition).catch(() => setError('Não foi possível salvar o desfazer.'));
      onSelectPage(previous.number);
    }}
    onEndTextEdit={undoHistory.endGroup}
    onUpdateTextBlock={(_number, id, patch, typing) => writeManual(
      blocksFor(page).map((block) => block.id === id ? { ...block, ...patch } : block),
      patch.text === undefined ? undefined : id,
      typing ? `${page.pageNumber}:${id}` : undefined,
    )}
    onReplacePageBlocks={(_number, updated) => writeManual(updated)}
    translation={{
      sources,
      changed,
      onAcceptSource: (id) => writeManual(blocksFor(page), id),
      toolbar: <div className="mt-2 space-y-2">
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass} disabled={exporting} onClick={onExit}>Voltar ao OCR original</button>
          <button type="button" className={buttonClass} disabled={busy || exporting || !!progress || !pendingHere}
            onClick={() => void runTranslation([page])}>Traduzir página</button>
          <button type="button" className={buttonClass} disabled={busy || exporting || !!progress || !pendingBook}
            onClick={() => void runTranslation(pages)}>Traduzir páginas com OCR</button>
          {progress && <button type="button" className={buttonClass} onClick={pause}>Pausar tradução</button>}
          <button type="button" className={buttonClass} disabled={!hasTranslation || exporting || !!progress}
            onClick={() => void download('txt')}>Exportar TXT em português</button>
          <button type="button" className={buttonClass} disabled={!hasPdf || busy || exporting || !!progress}
            onClick={() => void download('pdf')}>Exportar PDF das páginas traduzidas</button>
        </div>
        {progress && <p className="text-xs text-slate-700" role="status">
          {progress.done ? `Traduzindo · ${progress.done} de ${progress.total}` : 'Preparando o tradutor local e lendo o primeiro bloco…'}
        </p>}
        {exporting && <p className="text-xs text-slate-700" role="status">Exportando edição em português…</p>}
        {notice && <p className="text-xs text-slate-700" role="status">{notice}</p>}
        {error && <p className="text-xs text-red-700" role="alert">{error}</p>}
      </div>,
    }}
  />;
}
