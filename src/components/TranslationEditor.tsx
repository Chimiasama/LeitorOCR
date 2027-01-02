import { formatsAfterEdit } from '../lib/textFormatting';
import { askLocalAi } from '../lib/localAi';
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
  aiAvailable: boolean;
  onWorking: (working: boolean) => void;
  onSelectPage: (pageNumber: number) => void;
  onExit: () => void;
  onDownloadText: (text: string) => Promise<void>;
  onDownloadPdf: (pages: PageOcrResult[]) => Promise<void>;
}

const buttonClass = 'min-h-10 rounded-lg border border-slate-200 px-3 text-xs font-medium hover:bg-slate-50 disabled:opacity-40';

export function TranslationEditor({
  documentId, pages, page, previousPage, nextPage, busy, aiAvailable, onWorking, onSelectPage, onExit, onDownloadText, onDownloadPdf,
}: Props) {
  const [edition, setEdition] = useState<Map<number, TranslationPage>>();
  const undoHistory = useUndoHistory<{ number: number; edition: TranslationPage }>();
  const latestEdition = useRef(new Map<number, TranslationPage>());
  const translator = useRef<{ close: () => void } | null>(null);
  const [engineChoice, setEngineChoice] = useState<'offline' | 'ai'>('offline');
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
      onWorking(false);
    };
  }, [documentId, onWorking]);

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
      ...previous,
      blocks,
      sources: confirmed && sourceText !== undefined
        ? { ...previous?.sources, [confirmed]: sourceText }
        : previous?.sources ?? {},
    };
    await persistEdition(source.pageNumber, updated);
  };

  const writeManual = (updated: TextBlock[], confirmed?: string, group?: string) => {
    if (translator.current) return;
    undoHistory.record({
      number: page.pageNumber,
      edition: latestEdition.current.get(page.pageNumber) ?? { blocks: [], sources: {} },
    }, group);
    void writePage(page, updated, confirmed).catch(() => setError('Não foi possível salvar a alteração em português.'));
  };

  function deleteBox(id: string) {
    if (translator.current) return;
    const previous = latestEdition.current.get(page.pageNumber) ?? { blocks: [], sources: {} };
    undoHistory.record({ number: page.pageNumber, edition: previous });
    void persistEdition(page.pageNumber, {
      ...previous,
      blocks: previous.blocks.filter((block) => block.id !== id),
      deleted: [...previous.deleted ?? [], id],
    }).catch(() => setError('Não foi possível salvar a exclusão.'));
  }

  async function runTranslation(batch: PageOcrResult[], review = false) {
    if (translator.current || !edition || busy || (review && !aiAvailable)) return;
    const pending = batch.flatMap((source) => {
      if (source.status !== 'done') return [];
      const translated = new Map(blocksFor(source).map(({ id, text }) => [id, text]));
      return source.textBlocks.flatMap((block) => {
        const text = translated.get(block.id);
        return block.text.trim() && text !== undefined && (review ? !!text.trim() : !text.trim())
          ? [{ pageNumber: source.pageNumber, block, text }] : [];
      });
    });
    if (!pending.length) return;
    setError('');
    setNotice('');
    setProgress({ done: 0, total: pending.length });
    onWorking(true);
    const useAi = review || engineChoice === 'ai';
    let engine: { close: () => void } | undefined;
    let suggestions = 0;
    let pauseRequested = false;
    let failed = 0;
    let firstError = '';
    try {
      const offline = useAi ? undefined : createTranslator();
      engine = { close: () => { pauseRequested = true; offline?.close(); } };
      translator.current = engine;
      for (const [index, item] of pending.entries()) {
        if (translator.current !== engine || pauseRequested) break;
        const { pageNumber, block, text: previousText } = item;
        try {
          const result = offline ? { text: await offline.translate(block.text), reason: '' }
            : await askLocalAi(review ? 'review' : 'translate', block.text, previousText);
          const source = currentPages.current.find((entry) => entry.pageNumber === pageNumber);
          if (translator.current !== engine) break;
          if (source?.textBlocks.some((entry) => entry.id === block.id && entry.text === block.text)) {
            const current = blocksFor(source);
            if (current.some(({ id, text }) => id === block.id && text === previousText)) {
              if (review) {
                const previous = latestEdition.current.get(pageNumber) ?? { blocks: [], sources: {} };
                const reviews = { ...previous.reviews };
                delete reviews[block.id];
                if (result.text && result.text !== previousText.trim()) {
                  reviews[block.id] = { original: block.text, previousText, ...result };
                  suggestions++;
                }
                await persistEdition(pageNumber, { ...previous, reviews });
              } else {
                undoHistory.clear();
                await writePage(source, current.map((entry) => entry.id === block.id ? { ...entry, text: result.text, formats: formatsAfterEdit(entry, result.text) } : entry), block.id);
              }
            }
          }
        } catch (err) {
          if (pauseRequested || translator.current !== engine) break;
          if (!useAi) throw err;
          failed++;
          firstError ||= err instanceof Error ? err.message : 'Falha na IA local.';
        }
        if (translator.current === engine) setProgress({ done: index + 1, total: pending.length });
      }
      if (translator.current === engine) {
        if (failed) setError(`${failed} blocos com falha. ${firstError}`);
        if (pauseRequested) setNotice('Processamento pausado.');
        else if (review) setNotice(`${suggestions} sugestões de revisão.`);
      }
    } catch (err) {
      if (!engine || translator.current === engine) {
        setError(`O processamento parou. ${err instanceof Error ? err.message : 'Tente novamente.'}`);
      }
    } finally {
      if (translator.current === engine || !engine) {
        engine?.close();
        translator.current = null;
        setProgress(null);
        onWorking(false);
      }
    }
  }

  const decideReview = (id: string, accept: boolean) => {
    const previous = latestEdition.current.get(page.pageNumber);
    const suggestion = previous?.reviews?.[id];
    if (!previous || !suggestion || sources[id] !== suggestion.original ||
      blocksFor(page).find((block) => block.id === id)?.text !== suggestion.previousText) return;
    undoHistory.record({ number: page.pageNumber, edition: previous });
    const reviews = { ...previous.reviews };
    delete reviews[id];
    const updated = accept ? {
      blocks: blocksFor(page).map((block) => block.id === id ? { ...block, text: suggestion.text, formats: formatsAfterEdit(block, suggestion.text) } : block),
      sources: { ...previous.sources, [id]: suggestion.original },
    } : {};
    void persistEdition(page.pageNumber, { ...previous, ...updated, reviews })
      .catch(() => setError('Não foi possível salvar a revisão.'));
  };
  const reviews = Object.entries(edition?.get(page.pageNumber)?.reviews ?? {}).filter(([id, suggestion]) =>
    sources[id] === suggestion.original && blocks.some((block) => block.id === id && block.text === suggestion.previousText));

  const countPending = (source: PageOcrResult) => {
    if (source.excluded || source.status !== 'done') return 0;
    const saved = edition?.get(source.pageNumber);
    const translated = new Map(translationBlocks(source.textBlocks, saved).map(({ id, text }) => [id, text]));
    return source.textBlocks.filter(({ id, text }) => text.trim() && translated.has(id) && !translated.get(id)?.trim()).length;
  };
  const pendingHere = countPending(page);
  const pendingBook = pages.reduce((total, source) => total + countPending(source), 0);
  const hasTranslation = edition && pages.some((source) => !source.excluded && source.status === 'done' &&
    source.textBlocks.some(({ id }) => edition.get(source.pageNumber)?.blocks.some((entry) => entry.id === id && entry.text.trim())));
  const readyPages = pages.filter((source) => !source.excluded && source.status === 'done' && source.textBlocks.some(({ text }) => text.trim()) &&
    !countPending(source));
  const hasPdf = readyPages.length > 0;

  async function download(kind: 'txt' | 'pdf') {
    setError('');
    setExporting(true);
    try {
      if (kind === 'pdf') {
        const complete = new Set(readyPages.map(({ pageNumber }) => pageNumber));
        await onDownloadPdf(pages.filter((source) => !source.excluded && (source.status === 'image' || complete.has(source.pageNumber)))
          .map((source) => ({ ...source, textBlocks: blocksFor(source).filter(({ text }) => text.trim()) })));
      } else {
        await onDownloadText(pages.filter((source) => !source.excluded).map((source) => {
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
    queueBusy={busy || exporting || !!progress}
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
      blocksFor(page).map((block) => block.id === id ? { ...block, ...patch, formats: patch.text === undefined ? patch.formats ?? block.formats : formatsAfterEdit(block, patch.text) } : block),
      patch.text === undefined ? undefined : id,
      typing ? `${page.pageNumber}:${id}` : undefined,
    )}
    onDeleteTextBlock={(_number, id) => deleteBox(id)}
    onReplacePageBlocks={(_number, updated) => writeManual(updated)}
    translation={{
      sources,
      changed,
      onAcceptSource: (id) => writeManual(blocksFor(page), id),
      toolbar: <div className="mt-2 space-y-2">
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass} disabled={exporting || !!progress} onClick={onExit}>Voltar ao OCR original</button>
          <select aria-label="Motor da tradução" className={buttonClass} disabled={!!progress}
            value={engineChoice} onChange={(event) => setEngineChoice(event.target.value === 'ai' ? 'ai' : 'offline')}>
            <option value="offline">Tradutor offline</option>
            <option value="ai" disabled={!aiAvailable}>IA local</option>
          </select>
          <button type="button" className={buttonClass} disabled={busy || exporting || !!progress || !pendingHere || (engineChoice === 'ai' && !aiAvailable)}
            onClick={() => void runTranslation([page])}>Traduzir página</button>
          <button type="button" className={buttonClass} disabled={busy || exporting || !!progress || !pendingBook || (engineChoice === 'ai' && !aiAvailable)}
            onClick={() => void runTranslation(pages)}>Traduzir páginas com OCR</button>
          <button type="button" className={buttonClass} disabled={busy || exporting || !!progress || !aiAvailable || !blocks.some(({ text }) => text.trim())}
            onClick={() => void runTranslation([page], true)}>Revisar tradução da página com IA</button>
          <button type="button" className={buttonClass} disabled={busy || exporting || !!progress || !aiAvailable || !hasTranslation}
            onClick={() => void runTranslation(pages, true)}>Revisar traduções do livro com IA</button>
          {progress && <button type="button" className={buttonClass}
            onClick={() => translator.current?.close()}>Pausar processamento</button>}
          <button type="button" className={buttonClass} disabled={!hasTranslation || exporting || !!progress}
            onClick={() => void download('txt')}>Exportar TXT em português</button>
          <button type="button" className={buttonClass} disabled={!hasPdf || busy || exporting || !!progress}
            onClick={() => void download('pdf')}>Exportar PDF das páginas traduzidas</button>
        </div>
        {progress && <p className="text-xs text-slate-700" role="status">
          Processando · {progress.done} de {progress.total} blocos
        </p>}
        {reviews.length > 0 && <details className="max-h-48 overflow-y-auto rounded border border-blue-200 p-2 text-xs">
          <summary className="cursor-pointer font-medium">Sugestões da IA nesta página ({reviews.length})</summary>
          <ul className="space-y-2">
            {reviews.map(([id, suggestion]) => <li key={id} className="mt-2 space-y-1 border-t pt-2">
              <p className="whitespace-pre-wrap">Original · {suggestion.original}</p>
              <p className="whitespace-pre-wrap">Tradução atual · {suggestion.previousText}</p>
              <p className="whitespace-pre-wrap">Sugestão · {suggestion.text}</p>
              <p>{suggestion.reason}</p>
              <button type="button" className={buttonClass} disabled={!!progress} onClick={() => decideReview(id, true)}>Aplicar sugestão</button>
              <button type="button" className={buttonClass} disabled={!!progress} onClick={() => decideReview(id, false)}>Descartar</button>
            </li>)}
          </ul>
        </details>}
        {exporting && <p className="text-xs text-slate-700" role="status">Exportando edição em português…</p>}
        {notice && <p className="text-xs text-slate-700" role="status">{notice}</p>}
        {error && <p className="text-xs text-red-700" role="alert">{error}</p>}
      </div>,
    }}
  />;
}
