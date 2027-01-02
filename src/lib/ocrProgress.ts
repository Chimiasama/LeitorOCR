import type { PageOcrResult } from '../types/ocr';
import type { TranslationPage } from './translation';

type Checkpoint = { documentId: string; page: PageOcrResult };

let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('leitorocr-progress', 3);
    request.onupgradeneeded = (event) => {
      const translations = request.result.createObjectStore('translations', { keyPath: ['documentId', 'pageNumber'] });
      translations.createIndex('documentId', 'documentId');
      if (event.oldVersion < 2) request.result.createObjectStore('books', { keyPath: 'id' });
      if (event.oldVersion > 0) return;
      const store = request.result.createObjectStore('pages', { keyPath: ['documentId', 'page.pageNumber'] });
      store.createIndex('documentId', 'documentId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

export async function readTranslation(documentId: string): Promise<Map<number, TranslationPage>> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('translations').objectStore('translations').index('documentId').getAll(documentId);
    request.onsuccess = () => resolve(new Map(
      (request.result as { pageNumber: number; edition: TranslationPage }[])
        .map(({ pageNumber, edition }) => [pageNumber, edition]),
    ));
    request.onerror = () => reject(request.error);
  });
}

export async function saveTranslation(documentId: string, pageNumber: number, edition: TranslationPage) {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('translations', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore('translations').put({ documentId, pageNumber, edition });
  });
}

export async function readProgress(documentId: string): Promise<Map<number, PageOcrResult>> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('pages').objectStore('pages').index('documentId').getAll(documentId);
    request.onsuccess = () => resolve(new Map(
      (request.result as Checkpoint[]).map(({ page }) => [page.pageNumber, page]),
    ));
    request.onerror = () => reject(request.error);
  });
}

export async function readProgressPages(documentId: string, pageNumbers: number[]): Promise<Map<number, PageOcrResult>> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pages');
    const store = tx.objectStore('pages');
    const pages = new Map<number, PageOcrResult>();
    for (const number of pageNumbers) {
      const request = store.get([documentId, number]);
      request.onsuccess = () => {
        const checkpoint: Checkpoint | undefined = request.result;
        if (checkpoint) pages.set(number, checkpoint.page);
      };
    }
    tx.oncomplete = () => resolve(pages);
    tx.onabort = () => reject(tx.error);
  });
}

export async function saveProgress(documentId: string, pages: PageOcrResult[]) {
  if (!pages.length) return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('pages', 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    const store = transaction.objectStore('pages');
    for (const page of pages) {
      store.put({ documentId, page: { ...page, previewImageUrl: undefined } });
    }
  });
}

export interface SavedBook {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  totalPages: number;
  reviewed: boolean;
}

async function booksTransaction<T>(mode: IDBTransactionMode, action: (tx: IDBTransaction) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['books', 'pages', 'translations'], mode);
    const request = action(tx);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

export function getBooks() {
  return booksTransaction<SavedBook[]>('readonly', (tx) => tx.objectStore('books').getAll());
}

export function rememberBook(book: SavedBook, preserveReviewed = false) {
  return booksTransaction<IDBValidKey>('readwrite', (tx) => {
    const store = tx.objectStore('books');
    return preserveReviewed ? store.add(book) : store.put(book);
  }).catch((error) => {
    if (!preserveReviewed || error?.name !== 'ConstraintError') throw error;
  });
}

export function forgetBook(id: string) {
  return booksTransaction<undefined>('readwrite', (tx) => {
    for (const store of ['pages', 'translations']) {
      const cursor = tx.objectStore(store).index('documentId').openCursor(IDBKeyRange.only(id));
      cursor.onsuccess = () => {
        if (cursor.result) {
          cursor.result.delete();
          cursor.result.continue();
        }
      };
    }
    return tx.objectStore('books').delete(id);
  });
}

export async function matchSavedBook(id: string): Promise<string> {
  const books = await getBooks();
  if (books.some((book) => book.id === id)) return id;
  const [name, size, , fingerprints] = JSON.parse(id);
  const match = books.filter((book) => {
    const [savedName, savedSize, , savedFingerprints] = JSON.parse(book.id);
    return name === savedName && size === savedSize &&
      JSON.stringify(fingerprints) === JSON.stringify(savedFingerprints);
  });
  return match.length === 1 ? match[0].id : id;
}

export async function restoreBookBackup(file: File) {
  const backup = JSON.parse(await file.text()) as {
    version: number; book: SavedBook; pages: PageOcrResult[];
  };
  const { book, pages } = backup;
  if (backup.version !== 1 || !book || typeof book.id !== 'string' ||
      typeof book.fileName !== 'string' || !Number.isSafeInteger(book.fileSizeBytes) ||
      !Number.isSafeInteger(book.totalPages) || book.totalPages < 1 ||
      typeof book.reviewed !== 'boolean' || !Array.isArray(pages) || pages.length > book.totalPages) {
    throw new Error('Arquivo de revisão inválido.');
  }
  const identity: unknown = JSON.parse(book.id);
  if (!Array.isArray(identity) || identity[0] !== book.fileName || identity[1] !== book.fileSizeBytes ||
      !Array.isArray(identity[3]) || !identity[3].every((part) => part === null || typeof part === 'string') ||
      new Set(pages.map((page) => page?.pageNumber)).size !== pages.length ||
      pages.some((page) => !page || !Number.isInteger(page.pageNumber) || page.pageNumber < 1 ||
        page.pageNumber > book.totalPages || !['done', 'image', 'error', 'pending'].includes(page.status) ||
        !Number.isFinite(page.widthPt) || !Number.isFinite(page.heightPt) ||
        !Array.isArray(page.textBlocks) || !Array.isArray(page.illustrations) ||
        (page.aiTriageHash !== undefined && !/^[0-9a-f]{64}$/u.test(page.aiTriageHash)) ||
        (page.excluded !== undefined && typeof page.excluded !== 'boolean') ||
        (page.visualReview !== undefined && (!page.visualReview ||
          !['marked', 'ready', 'error'].includes(page.visualReview.state) ||
          (page.visualReview.reason !== undefined && typeof page.visualReview.reason !== 'string') ||
          (page.visualReview.error !== undefined && typeof page.visualReview.error !== 'string') ||
          (page.visualReview.candidates !== undefined && (!Array.isArray(page.visualReview.candidates) ||
            page.visualReview.candidates.some((block) => !block || typeof block.id !== 'string' || typeof block.text !== 'string' ||
              (block.comparison !== undefined && (!block.comparison ||
                !['both', 'original', 'filtered'].includes(block.comparison.source) ||
                (block.comparison.engine !== undefined && block.comparison.engine !== 'tesseract') ||
                (block.comparison.originalText !== undefined && typeof block.comparison.originalText !== 'string'))) ||
              ![block.xmin, block.xmax, block.ymin, block.ymax].every(Number.isFinite)))))) ||
        page.textBlocks.some((block) => !block || typeof block.id !== 'string' || typeof block.text !== 'string' ||
          (block.lines !== undefined && (!Array.isArray(block.lines) ||
            block.lines.some((line) => !line || typeof line.text !== 'string')))))) {
    throw new Error('As páginas do arquivo de revisão são inválidas.');
  }
  if (await matchSavedBook(book.id) !== book.id || (await getBooks()).some((entry) => entry.id === book.id)) {
    throw new Error('Já existe uma revisão deste livro neste aparelho. Guarde uma cópia dela antes de importar outra.');
  }
  await booksTransaction<IDBValidKey>('readwrite', (tx) => {
    for (const page of pages) {
      tx.objectStore('pages').put({ documentId: book.id, page: { ...page, previewImageUrl: undefined } });
    }
    return tx.objectStore('books').add(book);
  });
}
