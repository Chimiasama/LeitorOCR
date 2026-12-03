import type { PageOcrResult } from '../types/ocr';

type Checkpoint = { documentId: string; page: PageOcrResult };

let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('leitorocr-progress', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('pages', { keyPath: ['documentId', 'page.pageNumber'] });
      store.createIndex('documentId', 'documentId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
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
