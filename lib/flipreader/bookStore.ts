import { sessionManager } from '@/lib/session/composition';
import { openPdfSource } from './loaders';
import type { BookDoc, ImageSource, PageItem, PagesDoc, Source } from './types';

/**
 * The open flip book, kept in this browser (IndexedDB) so a page refresh reopens it where it was instead of going
 * back to the home page. One book per signed-in person. The files (PDFs, pictures) are written once each; on every
 * change only the small page list is written again.
 */

const DB_NAME = 'flip-reader-book';
const BOOKS = 'books';
const FILES = 'files';
const FLAG = 'reader.savedBook.';

type SavedSource = { id: string; kind: 'pdf'; name: string; key: string; file: File } | ImageSource;
type SavedItem = (Omit<Extract<PageItem, { type: 'pdf' }>, 'src'> | Omit<Extract<PageItem, { type: 'image' }>, 'src'>) & { srcId: string };
type SavedBook =
    | { kind: 'pages'; key: string; title: string; ratio: number; rev: number; sourceIds: string[]; items: SavedItem[] }
    | { kind: 'text'; files: File[] };

const user = () => sessionManager.activeUserId();

function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            req.result.createObjectStore(BOOKS);
            req.result.createObjectStore(FILES);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function done(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

function get<T>(store: IDBObjectStore, key: IDBValidKey): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => reject(req.error);
    });
}

function keys(store: IDBObjectStore): Promise<IDBValidKey[]> {
    return new Promise((resolve, reject) => {
        const req = store.getAllKeys();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

/** Whether this browser has a saved book for the signed-in person (synchronous, for the first render). */
export function hasSavedBook(): boolean {
    try {
        return typeof window !== 'undefined' && localStorage.getItem(FLAG + user()) === '1';
    } catch {
        return false;
    }
}

function setFlag(on: boolean) {
    try {
        if (on) localStorage.setItem(FLAG + user(), '1');
        else localStorage.removeItem(FLAG + user());
    } catch {
        /* storage blocked: the book is simply not reopened after a refresh */
    }
}

/** files of this person already written, so they are not written again on every change */
const written = new Set<string>();

/** Saves the open book. `files` = the files a text / EPUB book was opened from (it is rebuilt from them). */
export async function saveBook(doc: BookDoc, files?: File[]): Promise<void> {
    const u = user();
    const db = await open();
    try {
        if (doc.kind === 'text') {
            if (!files?.length) return;
            const tx = db.transaction(BOOKS, 'readwrite');
            tx.objectStore(BOOKS).put({ kind: 'text', files } satisfies SavedBook, u);
            await done(tx);
            setFlag(true);
            return;
        }
        // the files (only those not written yet), then the page list
        const used = new Set(doc.items.map((it) => it.src.id));
        const sources = doc.sources.filter((s) => used.has(s.id));
        const tx = db.transaction([BOOKS, FILES], 'readwrite');
        const fileStore = tx.objectStore(FILES);
        for (const s of sources) {
            const k = `${u}:${s.id}`;
            if (written.has(k)) continue;
            const saved: SavedSource = s.kind === 'pdf' ? { id: s.id, kind: 'pdf', name: s.name, key: s.key, file: s.file } : s;
            fileStore.put(saved, k);
            written.add(k);
        }
        // files no longer used by any page are removed
        for (const k of await keys(fileStore)) {
            const ks = String(k);
            if (ks.startsWith(`${u}:`) && !used.has(ks.slice(u.length + 1))) {
                fileStore.delete(k);
                written.delete(ks);
            }
        }
        const items: SavedItem[] = doc.items.map(({ src, ...rest }) => ({ ...rest, srcId: src.id }) as SavedItem);
        const book: SavedBook = { kind: 'pages', key: doc.key, title: doc.title, ratio: doc.ratio, rev: doc.rev, sourceIds: sources.map((s) => s.id), items };
        tx.objectStore(BOOKS).put(book, u);
        await done(tx);
        setFlag(true);
    } finally {
        db.close();
    }
}

/**
 * The saved book of the signed-in person: a pages book rebuilt as it was, or the files of a text book to open again.
 * Null when there is none (or it can no longer be read).
 */
export async function loadSavedBook(nextId: number): Promise<{ doc: PagesDoc } | { files: File[] } | null> {
    const u = user();
    const db = await open();
    try {
        const tx = db.transaction([BOOKS, FILES], 'readonly');
        const book = await get<SavedBook>(tx.objectStore(BOOKS), u);
        if (!book) return null;
        if (book.kind === 'text') return book.files?.length ? { files: book.files } : null;
        const fileStore = tx.objectStore(FILES);
        const saved = await Promise.all(book.sourceIds.map((id) => get<SavedSource>(fileStore, `${u}:${id}`)));
        const sources = new Map<string, Source>();
        for (const s of saved) {
            if (!s) continue;
            if (s.kind === 'pdf') {
                const pdf = await openPdfSource(s.file);
                sources.set(s.id, { ...pdf, id: s.id, key: s.key, name: s.name });
            } else sources.set(s.id, s);
            written.add(`${u}:${s.id}`);
        }
        const items: PageItem[] = [];
        for (const { srcId, ...rest } of book.items) {
            const src = sources.get(srcId);
            if (src) items.push({ ...rest, src } as PageItem);
        }
        if (!items.length) return null;
        return {
            doc: { id: nextId, key: book.key, kind: 'pages', title: book.title, pageCount: items.length, items, sources: Array.from(sources.values()), ratio: book.ratio, rev: book.rev },
        };
    } finally {
        db.close();
    }
}

/** Forgets the saved book of the signed-in person. */
export async function clearSavedBook(): Promise<void> {
    const u = user();
    setFlag(false);
    const db = await open();
    try {
        const tx = db.transaction([BOOKS, FILES], 'readwrite');
        tx.objectStore(BOOKS).delete(u);
        const fileStore = tx.objectStore(FILES);
        for (const k of await keys(fileStore)) {
            if (String(k).startsWith(`${u}:`)) {
                fileStore.delete(k);
                written.delete(String(k));
            }
        }
        await done(tx);
    } finally {
        db.close();
    }
}
