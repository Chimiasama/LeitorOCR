import { useEffect, useRef, useState } from 'react';
import { forgetBook, getBooks, readProgress, rememberBook, restoreBookBackup, type SavedBook } from '../lib/ocrProgress';

interface Props {
  busy: boolean;
  revision: number;
  onOpen: () => void;
  onDownload: (blob: Blob, filename: string) => Promise<void>;
  onForget: (id: string) => Promise<void>;
}

type Entry = SavedBook & { read: number; errors: number; images: number; excluded: number };

export function SavedBooks({ busy, revision, onOpen, onDownload, onForget }: Props) {
  const importInput = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [remove, setRemove] = useState<string>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    void getBooks().then((books) => Promise.all(books.map(async (book) => {
      const pages = [...(await readProgress(book.id)).values()];
      const active = pages.filter((page) => !page.excluded);
      return {
        ...book,
        read: active.filter((page) => page.status === 'done').length,
        errors: active.filter((page) => page.status === 'error').length,
        images: active.filter((page) => page.status === 'image').length,
        excluded: pages.length - active.length,
      };
    }))).then((books) => {
      if (active) setEntries(books.sort((a, b) => a.fileName.localeCompare(b.fileName)));
    }).catch(() => { if (active) setError('Não foi possível carregar os livros salvos.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision, version]);

  async function update(book: Entry, deleteBook: boolean) {
    setError('');
    setSaving(true);
    try {
      if (deleteBook) {
        await onForget(book.id);
        await forgetBook(book.id);
        setRemove(undefined);
      } else {
        const { id, fileName, fileSizeBytes, totalPages, reviewed } = book;
        await rememberBook({ id, fileName, fileSizeBytes, totalPages, reviewed: !reviewed });
      }
      setVersion((value) => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível salvar a alteração.');
    } finally {
      setSaving(false);
    }
  }

  async function backupBook(book: Entry) {
    setError('');
    setSaving(true);
    try {
      const { id, fileName, fileSizeBytes, totalPages, reviewed } = book;
      const pages = [...(await readProgress(id)).values()];
      const payload = { version: 1, book: { id, fileName, fileSizeBytes, totalPages, reviewed }, pages };
      await onDownload(new Blob([JSON.stringify(payload)], { type: 'application/json' }),
        `${fileName.replace(/\.pdf$/i, '')}.leitorocr.json`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível exportar a revisão.');
    } finally {
      setSaving(false);
    }
  }

  async function importBook(file: File) {
    setError('');
    setSaving(true);
    try {
      await restoreBookBackup(file);
      setVersion((value) => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível importar a revisão.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Meus livros</h1>
        <input type="file" ref={importInput} accept=".json,application/json" aria-label="Arquivo de revisão" className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file && !busy && !saving) void importBook(file);
            event.target.value = '';
          }} />
        <button type="button" disabled={busy || saving} onClick={() => importInput.current?.click()}
          className="min-h-10 rounded border px-3 text-xs disabled:opacity-50">Importar revisão</button>
      </div>
      <p className="text-sm text-slate-600">O progresso fica salvo neste aparelho. Para continuar a revisão, abra o mesmo PDF original.</p>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {loading && <p role="status" className="text-sm">Carregando livros…</p>}
      {!loading && !entries.length && <p className="text-sm">Nenhum livro nesta biblioteca. Abra um PDF para começar.</p>}
      {entries.map((book) => (
        <article key={book.id} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
          <h2 className="break-words text-sm font-semibold">{book.fileName}</h2>
          <p className="text-xs text-slate-600">
            {book.read} de {book.totalPages} páginas com OCR · {book.images} imagens · {book.errors} erros · {Math.max(0, book.totalPages - book.read - book.images - book.errors - book.excluded)} pendentes
            {book.excluded > 0 && ` · ${book.excluded} ${book.excluded === 1 ? 'excluída' : 'excluídas'}`}
            {book.reviewed && ' · Revisão concluída'}
          </p>
          <div className="flex flex-wrap gap-2 text-xs">
            <button type="button" disabled={busy || saving} onClick={onOpen} className="min-h-10 rounded bg-blue-700 px-3 text-white disabled:opacity-50">Abrir PDF original</button>
            <button type="button" disabled={busy || saving} onClick={() => void update(book, false)}
              className="min-h-10 rounded border px-3 disabled:opacity-50">{book.reviewed ? 'Reabrir revisão' : 'Marcar revisão concluída'}</button>
            <button type="button" disabled={busy || saving} onClick={() => void backupBook(book)}
              className="min-h-10 rounded border px-3 disabled:opacity-50">Exportar revisão</button>
            <button type="button" disabled={busy || saving} onClick={() => setRemove(book.id)}
              className="min-h-10 rounded border px-3 text-red-700 disabled:opacity-50">Apagar progresso</button>
          </div>
          {remove === book.id && <div className="space-y-2 rounded bg-red-50 p-3 text-sm">
            <p>Apagar as revisões salvas deste livro? O PDF original e os arquivos exportados serão mantidos.</p>
            <div className="flex gap-2">
              <button type="button" disabled={busy || saving} onClick={() => void update(book, true)} className="min-h-10 rounded bg-red-700 px-3 text-white">Apagar revisões</button>
              <button type="button" disabled={saving} onClick={() => setRemove(undefined)} className="min-h-10 rounded border px-3">Cancelar</button>
            </div>
          </div>}
        </article>
      ))}
    </section>
  );
}
