import type { PageDoc } from './types';

/**
 * Files handed from another part of Pacewise (for example the search bar's upload button) to the flip reader.
 * They live in memory only for the moment between the two screens.
 */
let pending: File[] = [];
/** document content of pages made from a document (the "Book" button), by their image file */
const pageDocs = new WeakMap<File, PageDoc>();

export function setPendingFiles(files: File[], docs?: Array<PageDoc | null>): void {
    pending = files;
    docs?.forEach((d, i) => {
        if (d && files[i]) pageDocs.set(files[i], d);
    });
}

/** The document content handed over with this page file, if any (taken once). */
export function takePageDoc(file: File): PageDoc | undefined {
    const d = pageDocs.get(file);
    pageDocs.delete(file);
    return d;
}

export function takePendingFiles(): File[] {
    const files = pending;
    pending = [];
    return files;
}

export function hasPendingFiles(): boolean {
  return pending.length > 0;
}
