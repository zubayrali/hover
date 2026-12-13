/**
 * Dedicated IndexedDB store (`hover-library`) for Hover's Home / Library /
 * History page and optional local reading momentum stats.
 *
 * Splits lightweight `metadata` from multi-MB `files` blobs so rendering the
 * Home shelf on every new tab reads only a few kilobytes and paints instantly.
 */

import {
  detectFormatFromBuffer,
  detectFormatFromFile,
  documentStorageKey,
} from "./format.js";
import {
  listRecentDocuments,
  parkInPage,
  readStoredRecentRecord,
  rememberOpenedDocument,
} from "./ingest.js";
import {
  computeReadingSummary,
  localDateKey,
} from "./reading_stats_logic.js";

import type { DocumentFormat } from "./format.js";
import type { PendingRecord } from "./ingest.js";
import type { DailyReadingStat, ReadingSummary } from "./reading_stats_logic.js";

export type { DailyReadingStat, ReadingSummary };

export interface LibraryItem {
  id: string;
  name: string;
  title: string;
  author: string | null;
  format: DocumentFormat;
  url: string | null;
  size: number;
  addedAt: number;
  lastOpenedAt: number | null;
  coverDataUrl: string | null;
  progress: number;
  progressLabel: string | null;
  hasLocalData: boolean;
  inLibrary: boolean;
}

export interface HistoryEntry {
  id: string;
  name: string;
  title: string;
  author: string | null;
  format: DocumentFormat;
  url: string | null;
  size: number;
  openedAt: number;
  openCount: number;
  progress: number;
  progressLabel: string | null;
  coverDataUrl: string | null;
  hasLocalData: boolean;
}

export interface DocumentMetaPatch {
  title?: string | null;
  author?: string | null;
  coverDataUrl?: string | null;
  progress?: number;
  progressLabel?: string | null;
}

const LIBRARY_DB_NAME = "hover-library";
const LIBRARY_DB_VERSION = 1;
const STORE_META = "metadata";
const STORE_FILES = "files";
const STORE_HISTORY = "history";
const STORE_STATS = "reading_stats";
const STORE_FLAGS = "flags";

const MAX_HISTORY_ENTRIES = 100;
const LEGACY_MIGRATED_FLAG = "migrated-legacy-recents-v1";

function stripExtension(name: string): string {
  return name.replace(/\.(?:pdf|epub)$/i, "").trim() || name;
}

function openLibraryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LIBRARY_DB_NAME, LIBRARY_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES);
      }
      if (!db.objectStoreNames.contains(STORE_HISTORY)) {
        db.createObjectStore(STORE_HISTORY, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_STATS)) {
        db.createObjectStore(STORE_STATS, { keyPath: "date" });
      }
      if (!db.objectStoreNames.contains(STORE_FLAGS)) {
        db.createObjectStore(STORE_FLAGS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txComplete(tx: IDBTransaction, db: IDBDatabase): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    };
  });
}

/**
 * Add a local PDF or EPUB directly to the persistent Library without forcing
 * an immediate open.
 */
export async function addFileToLibrary(
  file: File,
  extraMeta?: { title?: string | null; author?: string | null; coverDataUrl?: string | null },
): Promise<LibraryItem> {
  if (!file) throw new Error("No file provided");
  const buffer = await file.arrayBuffer();
  const format = detectFormatFromFile(file, buffer);
  if (!format) {
    throw new Error("Unsupported file type — choose a PDF or EPUB");
  }

  const id = documentStorageKey(file.name, buffer.byteLength, null);
  const now = Date.now();
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_META, STORE_FILES], "readwrite");
  const metaStore = tx.objectStore(STORE_META);
  const filesStore = tx.objectStore(STORE_FILES);

  const existing = (await reqPromise(metaStore.get(id))) as LibraryItem | undefined;
  const item: LibraryItem = {
    id,
    name: file.name,
    title: extraMeta?.title?.trim() || existing?.title || stripExtension(file.name),
    author: extraMeta?.author ?? existing?.author ?? null,
    format,
    url: null,
    size: buffer.byteLength,
    addedAt: existing?.addedAt ?? now,
    lastOpenedAt: existing?.lastOpenedAt ?? null,
    coverDataUrl: extraMeta?.coverDataUrl ?? existing?.coverDataUrl ?? null,
    progress: existing?.progress ?? 0,
    progressLabel: existing?.progressLabel ?? null,
    hasLocalData: true,
    inLibrary: true,
  };

  metaStore.put(item);
  filesStore.put(buffer, id);
  await txComplete(tx, db);
  return item;
}

/**
 * Record that a document (local or URL) was opened in the reader.
 * Local files are automatically persisted into the Library (`inLibrary: true`).
 */
export async function recordDocumentOpened(
  record: PendingRecord,
  meta?: { title?: string | null; author?: string | null; coverDataUrl?: string | null },
): Promise<LibraryItem> {
  const format =
    record.format ?? detectFormatFromBuffer(record.data, record.name) ?? "pdf";
  const id = documentStorageKey(record.name, record.data.byteLength, record.url);
  const now = Date.now();
  const isLocal = record.url === null;

  const db = await openLibraryDb();
  const tx = db.transaction([STORE_META, STORE_FILES, STORE_HISTORY], "readwrite");
  const metaStore = tx.objectStore(STORE_META);
  const filesStore = tx.objectStore(STORE_FILES);
  const historyStore = tx.objectStore(STORE_HISTORY);

  const existing = (await reqPromise(metaStore.get(id))) as LibraryItem | undefined;
  const existingHist = (await reqPromise(historyStore.get(id))) as HistoryEntry | undefined;

  const title =
    meta?.title?.trim() || existing?.title || stripExtension(record.name);
  const author = meta?.author ?? existing?.author ?? null;
  const coverDataUrl = meta?.coverDataUrl ?? existing?.coverDataUrl ?? null;

  const item: LibraryItem = {
    id,
    name: record.name,
    title,
    author,
    format,
    url: record.url,
    size: record.data.byteLength,
    addedAt: existing?.addedAt ?? now,
    lastOpenedAt: now,
    coverDataUrl,
    progress: existing?.progress ?? 0,
    progressLabel: existing?.progressLabel ?? null,
    hasLocalData: isLocal ? true : Boolean(existing?.hasLocalData),
    inLibrary: isLocal ? true : Boolean(existing?.inLibrary),
  };

  metaStore.put(item);
  if (isLocal && !existing?.hasLocalData) {
    filesStore.put(record.data, id);
  }

  const histEntry: HistoryEntry = {
    id,
    name: record.name,
    title,
    author,
    format,
    url: record.url,
    size: record.data.byteLength,
    openedAt: now,
    openCount: (existingHist?.openCount ?? 0) + 1,
    progress: item.progress,
    progressLabel: item.progressLabel,
    coverDataUrl,
    hasLocalData: item.hasLocalData,
  };
  historyStore.put(histEntry);

  // Enforce generous history cap (100 entries)
  const allHist = (await reqPromise(historyStore.getAll())) as HistoryEntry[];
  if (allHist.length > MAX_HISTORY_ENTRIES) {
    allHist.sort((a, b) => b.openedAt - a.openedAt);
    for (const stale of allHist.slice(MAX_HISTORY_ENTRIES)) {
      historyStore.delete(stale.id);
    }
  }

  await txComplete(tx, db);
  return item;
}

/**
 * Patch title, author, cover thumbnail, or reading progress on an existing
 * Library item and keep any matching History entry in sync.
 */
export async function updateLibraryDocumentMeta(
  id: string,
  patch: DocumentMetaPatch,
): Promise<void> {
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_META, STORE_HISTORY], "readwrite");
  const metaStore = tx.objectStore(STORE_META);
  const historyStore = tx.objectStore(STORE_HISTORY);

  const existing = (await reqPromise(metaStore.get(id))) as LibraryItem | undefined;
  const clampedProgress =
    typeof patch.progress === "number" && Number.isFinite(patch.progress)
      ? Math.max(0, Math.min(1, patch.progress))
      : undefined;

  if (existing) {
    const next: LibraryItem = {
      ...existing,
      title: patch.title?.trim() || existing.title,
      author: patch.author !== undefined ? patch.author : existing.author,
      coverDataUrl:
        patch.coverDataUrl !== undefined
          ? patch.coverDataUrl
          : existing.coverDataUrl,
      progress: clampedProgress !== undefined ? clampedProgress : existing.progress,
      progressLabel:
        patch.progressLabel !== undefined
          ? patch.progressLabel
          : existing.progressLabel,
    };
    metaStore.put(next);
  }

  const hist = (await reqPromise(historyStore.get(id))) as HistoryEntry | undefined;
  if (hist) {
    const nextHist: HistoryEntry = {
      ...hist,
      title: patch.title?.trim() || hist.title,
      author: patch.author !== undefined ? patch.author : hist.author,
      coverDataUrl:
        patch.coverDataUrl !== undefined
          ? patch.coverDataUrl
          : hist.coverDataUrl,
      progress: clampedProgress !== undefined ? clampedProgress : hist.progress,
      progressLabel:
        patch.progressLabel !== undefined
          ? patch.progressLabel
          : hist.progressLabel,
    };
    historyStore.put(nextHist);
  }

  await txComplete(tx, db);
}

export async function getLibraryItem(id: string): Promise<LibraryItem | null> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_META, "readonly");
  const item = (await reqPromise(tx.objectStore(STORE_META).get(id))) as
    | LibraryItem
    | undefined;
  await txComplete(tx, db);
  return item ?? null;
}

export async function listLibraryItems(): Promise<LibraryItem[]> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_META, "readonly");
  const all = (await reqPromise(tx.objectStore(STORE_META).getAll())) as LibraryItem[];
  await txComplete(tx, db);
  return all
    .filter((item) => item.inLibrary)
    .sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt));
}

export async function listHistoryEntries(): Promise<HistoryEntry[]> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_HISTORY, "readonly");
  const all = (await reqPromise(
    tx.objectStore(STORE_HISTORY).getAll(),
  )) as HistoryEntry[];
  await txComplete(tx, db);
  return all.sort((a, b) => b.openedAt - a.openedAt);
}

export async function getContinueReadingItem(): Promise<HistoryEntry | LibraryItem | null> {
  const history = await listHistoryEntries();
  for (const entry of history) {
    if (entry.url || entry.hasLocalData) return entry;
  }
  const library = await listLibraryItems();
  return library[0] ?? null;
}

/**
 * Prepare a document from Library or History to be opened by the reader.
 * Local files are parked into Hover's single pending handoff store (and
 * remembered as the last opened document so `resume` mode stays in sync).
 */
export async function openLibraryDocument(
  id: string,
): Promise<{ kind: "local" } | { kind: "url"; url: string }> {
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_META, STORE_FILES, STORE_HISTORY], "readonly");
  const meta = (await reqPromise(tx.objectStore(STORE_META).get(id))) as
    | LibraryItem
    | undefined;
  const hist = (await reqPromise(tx.objectStore(STORE_HISTORY).get(id))) as
    | HistoryEntry
    | undefined;
  const bytes = (await reqPromise(tx.objectStore(STORE_FILES).get(id))) as
    | ArrayBuffer
    | undefined;
  await txComplete(tx, db);

  const info = meta ?? hist;
  if (!info) throw new Error("Document not found in library");

  if (info.url) {
    return { kind: "url", url: info.url };
  }
  if (!bytes) {
    throw new Error("Stored file data is missing for this document");
  }

  const record: PendingRecord = {
    data: bytes,
    name: info.name,
    url: null,
    format: info.format,
  };
  await parkInPage(record);
  await rememberOpenedDocument(record);
  return { kind: "local" };
}

/**
 * Remove a book from the Library and free its stored file bytes.
 * History rows remain intact (with `hasLocalData: false`) unless explicitly
 * deleted from History.
 */
export async function removeFromLibrary(id: string): Promise<void> {
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_META, STORE_FILES, STORE_HISTORY], "readwrite");
  tx.objectStore(STORE_META).delete(id);
  tx.objectStore(STORE_FILES).delete(id);
  const histStore = tx.objectStore(STORE_HISTORY);
  const hist = (await reqPromise(histStore.get(id))) as HistoryEntry | undefined;
  if (hist) {
    histStore.put({ ...hist, hasLocalData: false });
  }
  await txComplete(tx, db);
}

export async function removeHistoryEntry(id: string): Promise<void> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_HISTORY, "readwrite");
  tx.objectStore(STORE_HISTORY).delete(id);
  await txComplete(tx, db);
}

export async function clearHistory(): Promise<void> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_HISTORY, "readwrite");
  tx.objectStore(STORE_HISTORY).clear();
  await txComplete(tx, db);
}

export async function addActiveReadingSeconds(
  dateKey: string,
  seconds: number,
  docId: string,
): Promise<void> {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_STATS, "readwrite");
  const store = tx.objectStore(STORE_STATS);
  const existing = (await reqPromise(store.get(dateKey))) as
    | DailyReadingStat
    | undefined;
  const docs = new Set(existing?.documentIds ?? []);
  if (docId) docs.add(docId);
  const next: DailyReadingStat = {
    date: dateKey,
    activeSeconds: Math.round((existing?.activeSeconds ?? 0) + seconds),
    documentIds: Array.from(docs),
  };
  store.put(next);
  await txComplete(tx, db);
}

export async function getReadingSummary(
  todayKey: string = localDateKey(),
): Promise<ReadingSummary> {
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_STATS, STORE_META], "readonly");
  const stats = (await reqPromise(
    tx.objectStore(STORE_STATS).getAll(),
  )) as DailyReadingStat[];
  const items = (await reqPromise(
    tx.objectStore(STORE_META).getAll(),
  )) as LibraryItem[];
  await txComplete(tx, db);

  const inProgressCount = items.filter(
    (item) => item.inLibrary && item.progress > 0 && item.progress < 0.98,
  ).length;
  return computeReadingSummary(stats, todayKey, inProgressCount);
}

/**
 * One-time migration from Hover's legacy 5-item `recent-documents` list in
 * `hover-pending-pdf` into `hover-library`, so existing users' books appear
 * immediately on the new Home page.
 */
export async function migrateLegacyRecentsIfNeeded(): Promise<void> {
  const db = await openLibraryDb();
  const checkTx = db.transaction(STORE_FLAGS, "readonly");
  const migrated = await reqPromise(
    checkTx.objectStore(STORE_FLAGS).get(LEGACY_MIGRATED_FLAG),
  );
  await txComplete(checkTx, db);
  if (migrated) return;

  try {
    const recents = await listRecentDocuments();
    for (const recent of recents) {
      const format: DocumentFormat =
        recent.format ??
        (recent.name.toLowerCase().endsWith(".epub") ? "epub" : "pdf");
      let bytes: ArrayBuffer | null = null;
      if (recent.hasData) {
        const stored = await readStoredRecentRecord(recent.id);
        bytes = stored?.data ?? null;
      }

      const dbWrite = await openLibraryDb();
      const tx = dbWrite.transaction(
        [STORE_META, STORE_FILES, STORE_HISTORY],
        "readwrite",
      );
      const metaStore = tx.objectStore(STORE_META);
      const filesStore = tx.objectStore(STORE_FILES);
      const historyStore = tx.objectStore(STORE_HISTORY);

      const existing = await reqPromise(metaStore.get(recent.id));
      const hasLocalData = Boolean(bytes);
      const title = stripExtension(recent.name);
      if (!existing) {
        const item: LibraryItem = {
          id: recent.id,
          name: recent.name,
          title,
          author: null,
          format,
          url: recent.url,
          size: recent.size,
          addedAt: recent.openedAt,
          lastOpenedAt: recent.openedAt,
          coverDataUrl: null,
          progress: 0,
          progressLabel: null,
          hasLocalData,
          inLibrary: hasLocalData,
        };
        metaStore.put(item);
        if (bytes) filesStore.put(bytes, recent.id);
      }

      const existingHist = await reqPromise(historyStore.get(recent.id));
      if (!existingHist) {
        const entry: HistoryEntry = {
          id: recent.id,
          name: recent.name,
          title,
          author: null,
          format,
          url: recent.url,
          size: recent.size,
          openedAt: recent.openedAt,
          openCount: 1,
          progress: 0,
          progressLabel: null,
          coverDataUrl: null,
          hasLocalData,
        };
        historyStore.put(entry);
      }
      await txComplete(tx, dbWrite);
    }
  } catch (err) {
    console.warn("[Library] Legacy recents migration failed:", err);
  }

  const flagDb = await openLibraryDb();
  const flagTx = flagDb.transaction(STORE_FLAGS, "readwrite");
  flagTx.objectStore(STORE_FLAGS).put(true, LEGACY_MIGRATED_FLAG);
  await txComplete(flagTx, flagDb);
}
