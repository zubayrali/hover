/**
 * Layer 1 — PDF source ingestion (page side).
 *
 * Every UI entry point (popup picker, in-viewer import, drag & drop, dev URL)
 * acquires PDF bytes in its own way, then hands them to the single PDF store
 * that the viewer drains on load. Acquisition differs per entry point; the
 * hand-off contract — a `{ data, name, url }` record — does not. Manually
 * chosen files are also copied under a persistent key so a fresh new-tab page
 * can restore the last selection. Keep all of that contract knowledge here so
 * callers only have to produce a File / bytes and decide how to open the viewer.
 *
 * That includes the draining half: `resolvePdfSource()` below is the viewer's
 * only question ("what am I opening?"), and it is answered here because every
 * answer involves this store.
 */

import {
  detectFormatFromBuffer,
  detectFormatFromFile,
  documentStorageKey,
} from "./format.js";

import type { DocumentFormat } from "./format.js";

export { documentStorageKey };
export type { DocumentFormat };

/** The hand-off record: bytes, a display name, and where they came from. */
export interface PendingRecord {
  data: ArrayBuffer;
  name: string;
  url: string | null;
  format?: DocumentFormat;
}

export interface PdfReadingPosition {
  kind?: "pdf";
  documentName: string;
  documentSize: number;
  pageIndex: number;
  fx: number;
  fy: number;
  scale: number;
  updatedAt: number;
}

export interface EpubReadingPosition {
  kind: "epub";
  documentName: string;
  documentSize: number;
  cfi: string;
  spineIndex: number;
  fraction: number;
  updatedAt: number;
}

export type ReadingPosition = PdfReadingPosition | EpubReadingPosition;

export interface RecentDocument {
  id: string;
  name: string;
  url: string | null;
  size: number;
  openedAt: number;
  hasData: boolean;
  format?: DocumentFormat;
}

interface LastOpenedReference {
  historyId: string;
}

export interface LoadProgress {
  loaded: number;
  /** -1 when the length is unknown. */
  total: number;
  percent: number;
  phase: string;
}

/** How `resolvePdfSource()` reports what it is waiting on. */
export interface ResolveHooks {
  /**
   * A phase, with a 0-1 fraction when one is known and nothing when the wait is
   * indeterminate.
   */
  onStatus?: (message: string, fraction?: number) => void;
  /** The byte-level detail of a direct fetch. */
  onProgress?: (p: LoadProgress) => void;
}

const PENDING_DB_NAME = "hover-pending-pdf";
const PENDING_DB_STORE = "data";
const PENDING_KEY = "pending";
const LAST_OPENED_KEY = "last-opened";
const LAST_READING_POSITION_KEY = "last-reading-position";
const READING_POSITION_KEY_PREFIX = "reading-position:";
const RECENT_INDEX_KEY = "recent-documents";
const RECENT_KEY_PREFIX = "recent-document:";
const MAX_RECENT_DOCUMENTS = 5;

/** The URL a dev-mode viewer opens when nothing else was asked for. */
const DEV_DEFAULT_PDF_URL = "https://arxiv.org/pdf/2501.19393";

/**
 * True only in the packaged viewer page, as opposed to the dev server. The
 * protocol check is what separates the two: `chrome.runtime.id` is also
 * present in a content script running on an ordinary http page.
 */
export function isExtensionContext(): boolean {
  return (
    typeof chrome !== "undefined" &&
    !!chrome.runtime?.id &&
    ["chrome-extension:", "moz-extension:", "safari-web-extension:"].includes(
      window.location.protocol,
    )
  );
}

/**
 * Write a PDF record straight to IndexedDB from the current page context.
 * Every page that parks — popup, viewer, empty state, dev server — is on the
 * same origin as the viewer that will drain the record, so they share one DB.
 */
function writeStoreRecord<T>(key: string, value: T): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PENDING_DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(PENDING_DB_STORE);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(PENDING_DB_STORE, "readwrite");
      tx.objectStore(PENDING_DB_STORE).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
    req.onerror = () => reject(req.error);
  });
}

function deleteStoreRecord(key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PENDING_DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(PENDING_DB_STORE);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(PENDING_DB_STORE, "readwrite");
      tx.objectStore(PENDING_DB_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
    req.onerror = () => reject(req.error);
  });
}

export async function parkInPage(record: PendingRecord): Promise<void> {
  return writeStoreRecord(PENDING_KEY, record);
}

function recentDocumentId(record: PendingRecord): string {
  return documentStorageKey(record.name, record.data.byteLength, record.url);
}

async function readRecentIndex(): Promise<RecentDocument[]> {
  return (await readStoreRecord<RecentDocument[]>(RECENT_INDEX_KEY)) ?? [];
}

async function upsertRecentDocument(
  record: PendingRecord,
): Promise<RecentDocument> {
  const id = recentDocumentId(record);
  const format =
    record.format ??
    detectFormatFromBuffer(record.data, record.name) ??
    "pdf";
  const entry: RecentDocument = {
    id,
    name: record.name,
    url: record.url,
    size: record.data.byteLength,
    openedAt: Date.now(),
    hasData: record.url === null,
    format,
  };

  const existing = await readRecentIndex();
  const previous = existing.find((item) => item.id === id);
  if (entry.hasData && !previous?.hasData) {
    await writeStoreRecord(RECENT_KEY_PREFIX + id, { ...record, format });
  }

  const rest = existing.filter((item) => item.id !== id);
  const next = [entry, ...rest].slice(0, MAX_RECENT_DOCUMENTS);
  const evicted = existing.filter(
    (item) => !next.some((kept) => kept.id === item.id),
  );
  await writeStoreRecord(RECENT_INDEX_KEY, next);
  for (const item of evicted) {
    if (item.hasData) await deleteStoreRecord(RECENT_KEY_PREFIX + item.id);
  }
  return entry;
}

export async function rememberOpenedDocument(
  record: PendingRecord,
): Promise<void> {
  try {
    const entry = await upsertRecentDocument(record);
    if (record.url === null) {
      await writeStoreRecord(LAST_OPENED_KEY, { historyId: entry.id });
    }
  } catch (error) {
    console.warn("[Ingest] Failed to remember opened PDF:", error);
  }
}

export function listRecentDocuments(): Promise<RecentDocument[]> {
  return readRecentIndex();
}

export function readStoredRecentRecord(id: string): Promise<PendingRecord | null> {
  return readStoreRecord<PendingRecord>(RECENT_KEY_PREFIX + id);
}

export async function hasPendingDocument(): Promise<boolean> {
  try {
    const rec = await readStoreRecord<PendingRecord>(PENDING_KEY);
    return Boolean(rec?.data);
  } catch {
    return false;
  }
}

export async function openRecentDocument(id: string): Promise<void> {
  const entry = (await readRecentIndex()).find((item) => item.id === id);
  if (!entry) throw new Error("Recent PDF not found");
  if (!entry.hasData) throw new Error("Recent PDF has no stored bytes");

  const record = await readStoreRecord<PendingRecord>(RECENT_KEY_PREFIX + id);
  if (!record?.data) throw new Error("Recent PDF data is missing");
  await parkInPage(record);
  await writeStoreRecord(LAST_OPENED_KEY, { historyId: id });
}

/**
 * Ingest a File (popup picker, in-viewer import, drag & drop) into the pending
 * store and remember it as the last manual selection. Does not navigate — the
 * caller decides whether to open a new tab or reload the current viewer.
 */
export async function ingestFile(file: File): Promise<void> {
  if (!file) throw new Error("No file provided");
  const arrayBuffer = await file.arrayBuffer();
  const format = detectFormatFromFile(file, arrayBuffer);
  if (!format) {
    throw new Error("Unsupported file type — choose a PDF or EPUB");
  }
  const record: PendingRecord = {
    data: arrayBuffer,
    name: file.name,
    url: null,
    format,
  };
  await parkInPage(record);
  try {
    const recent = await upsertRecentDocument(record);
    await writeStoreRecord(LAST_OPENED_KEY, { historyId: recent.id });
    await writeStoreRecord(LAST_READING_POSITION_KEY, null);
  } catch (error) {
    console.warn("[Ingest] Failed to persist last opened document state:", error);
  }
}

// ============================================
// Draining: what is this viewer opening?
// ============================================

/**
 * Read and clear the pending record. Reading is destructive by design — the
 * bytes belong to exactly one viewer load, and leaving them behind would make
 * a plain reload reopen a document the user already closed.
 */
function consumePendingPdf(): Promise<PendingRecord | null> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PENDING_DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(PENDING_DB_STORE);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(PENDING_DB_STORE, "readwrite");
      const store = tx.objectStore(PENDING_DB_STORE);
      const getReq = store.get(PENDING_KEY);
      store.delete(PENDING_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve(getReq.result || null);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

function readStoreRecord<T>(key: string): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PENDING_DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(PENDING_DB_STORE);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(PENDING_DB_STORE, "readonly");
      const getReq = tx.objectStore(PENDING_DB_STORE).get(key);
      tx.oncomplete = () => {
        db.close();
        resolve(getReq.result || null);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

async function readLastPdf(): Promise<PendingRecord | null> {
  const stored = await readStoreRecord<PendingRecord | LastOpenedReference>(
    LAST_OPENED_KEY,
  );
  if (!stored) return null;
  if ("historyId" in stored) {
    return readStoreRecord<PendingRecord>(RECENT_KEY_PREFIX + stored.historyId);
  }
  return stored;
}

export function readLastReadingPosition(): Promise<ReadingPosition | null> {
  return readStoreRecord<ReadingPosition>(LAST_READING_POSITION_KEY);
}

export function saveLastReadingPosition(
  position: ReadingPosition,
): Promise<void> {
  return writeStoreRecord(LAST_READING_POSITION_KEY, position);
}

export function readDocumentReadingPosition(
  docKey: string,
): Promise<ReadingPosition | null> {
  return readStoreRecord<ReadingPosition>(READING_POSITION_KEY_PREFIX + docKey);
}

export function saveDocumentReadingPosition(
  docKey: string,
  position: ReadingPosition,
): Promise<void> {
  return writeStoreRecord(READING_POSITION_KEY_PREFIX + docKey, position);
}

/**
 * Fetch a PDF over the network, reporting download progress when the server
 * gives us a content-length to measure against.
 */
export async function fetchPdfFromUrl(
  url: string,
  onProgress?: (p: LoadProgress) => void,
): Promise<ArrayBuffer> {
  if (url.startsWith("file:")) return readFileUrl(url, onProgress);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }

  const contentLength = response.headers.get("content-length");
  const total = contentLength ? parseInt(contentLength, 10) : -1;

  if (!(total > 0 && response.body)) {
    return await response.arrayBuffer();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    chunks.push(value);
    loaded += value.length;

    if (onProgress) {
      const percent = Math.round((loaded / total) * 100);
      onProgress({ loaded, total, percent, phase: "downloading" });
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return combined.buffer as ArrayBuffer;
}

// Only Chrome has a switch that lets the viewer read file: URLs. Firefox's
// local-file permission covers content scripts alone, and Safari has none, so
// both go through the file picker.
export const FILE_ACCESS_MESSAGE =
  __TARGET__ === "chrome"
    ? 'Could not read this local file. Enable "Allow access to file URLs" ' +
      "for Hover on the browser's extensions page, then reload."
    : 'Could not read this local file. Open it with "Open Local PDF" from ' +
      "the Hover toolbar button instead.";

/**
 * Read a file: URL into a buffer. Local PDFs land here rather than in the
 * fetch above because the Fetch API refuses the file: scheme; XHR does not,
 * and an extension page may use it once the user has granted file access.
 * This is also why the background never parks a local PDF — a service worker
 * has no XMLHttpRequest, so the viewer page is the only context that can read
 * one.
 */
function readFileUrl(
  url: string,
  onProgress?: (p: LoadProgress) => void,
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url);
    xhr.responseType = "arraybuffer";
    xhr.onprogress = (e) => {
      if (!onProgress) return;
      const total = e.lengthComputable ? e.total : -1;
      onProgress({
        loaded: e.loaded,
        total,
        percent: total > 0 ? Math.round((e.loaded / total) * 100) : 0,
        phase: "downloading",
      });
    };
    xhr.onload = () => {
      // A successful file: read reports status 0, not 200.
      if (xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 300)) {
        reject(new Error(`HTTP ${xhr.status}`));
      } else if (
        !xhr.response ||
        (xhr.response as ArrayBuffer).byteLength === 0
      ) {
        reject(new Error(FILE_ACCESS_MESSAGE));
      } else {
        resolve(xhr.response as ArrayBuffer);
      }
    };
    // Denied file access looks exactly like any other network error here —
    // there is no separate signal to distinguish it from a missing file.
    xhr.onerror = () => reject(new Error(FILE_ACCESS_MESSAGE));
    xhr.send();
  });
}

/** The `?file=` / `?url=` a dev-server viewer was opened with. */
export function getDevUrl(): string | null {
  const urlParams = new URLSearchParams(window.location.search);
  return urlParams.get("file") || urlParams.get("url");
}

/** The `?url=` the extension viewer was opened with, if any. */
export function getIntendedUrl(): string | null {
  if (!isExtensionContext()) return getDevUrl();
  return new URLSearchParams(window.location.search).get("url");
}

/** Derive a display name from a URL, ignoring any query string. */
function nameFromUrl(url: string): string {
  return url.split("/").pop()?.split("?")[0] || "document.pdf";
}

/**
 * Answer the viewer's one question: what document am I opening, and where did
 * it come from?
 *
 * Extension sources, in the order they are tried:
 *
 *   1. The pending store — Chrome/Safari park bytes there from the content
 *      script before the viewer tab even exists.
 *   2. The background, asked to fetch `?url=` into the pending store. Firefox
 *      lands here: its webRequest redirect gives a URL and nothing parked.
 *      Routing through the store keeps one viewer code path across browsers,
 *      and keeps bytes on the UTF-8-safe buffer route.
 *   3. A direct fetch of `?url=`, if the background hand-off produced nothing —
 *      a messaging hiccup or an event-page restart should still render.
 *   4. The last manually selected file, unless `?picker=1` explicitly asked
 *      for the picker. This is what lets the new-tab override restore the
 *      user's document instead of showing the empty state every time.
 *
 * Dev mode instead uses the `?file=`/`?url=` param, then the pending store,
 * then a default paper, so `bun dev` always shows something.
 *
 * `null` means there is nothing to open. In the extension that is the normal
 * landing for a viewer opened with nothing queued; the caller shows its empty
 * state. In dev it means every source came up empty, which is an error.
 */
export async function resolvePdfSource({
  onStatus = () => {},
  onProgress,
}: ResolveHooks = {}): Promise<PendingRecord | null> {
  const intendedUrl = getIntendedUrl();

  if (isExtensionContext()) {
    let pending = await consumePendingPdf();

    // A file: URL skips the background hand-off: the service worker can't read
    // local files, so asking it to park them only costs a round trip before
    // the viewer-side read below.
    if (!pending && intendedUrl && !intendedUrl.startsWith("file:")) {
      onStatus("Downloading document...");
      pending = await parkViaBackground(intendedUrl, onStatus);
    }

    if (pending) {
      console.log("[Ingest] Loading document from IDB:", pending.name);
      return {
        ...pending,
        url: pending.url || null,
        format:
          pending.format ??
          detectFormatFromBuffer(pending.data, pending.name) ??
          "pdf",
      };
    }

    if (intendedUrl) {
      console.log("[Ingest] Falling back to viewer-side fetch:", intendedUrl);
      onStatus("Downloading document...");
      const data = await fetchPdfFromUrl(intendedUrl, onProgress);
      const name = nameFromUrl(intendedUrl);
      return {
        data,
        name,
        url: intendedUrl,
        format: detectFormatFromBuffer(data, name) ?? "pdf",
      };
    }

    if (!new URLSearchParams(window.location.search).has("picker")) {
      try {
        const last = await readLastPdf();
        if (last) {
          console.log("[Ingest] Restoring last opened document:", last.name);
          onStatus("Restoring last opened document...");
          return {
            ...last,
            url: last.url || null,
            format:
              last.format ??
              detectFormatFromBuffer(last.data, last.name) ??
              "pdf",
          };
        }
      } catch (error) {
        console.warn("[Ingest] Failed to restore last opened document:", error);
      }
    }

    return null;
  }

  const devUrl = getDevUrl();
  if (devUrl) {
    console.log("[Ingest] DEV MODE - Loading from URL:", devUrl);
    onStatus("Downloading document...");
    const data = await fetchPdfFromUrl(devUrl, onProgress);
    const name = nameFromUrl(devUrl);
    return {
      data,
      name,
      url: devUrl,
      format: detectFormatFromBuffer(data, name) ?? "pdf",
    };
  }

  const pending = await consumePendingPdf();
  if (pending) {
    console.log("[Ingest] DEV MODE - Loading from IDB:", pending.name);
    return {
      ...pending,
      url: pending.url || null,
      format:
        pending.format ??
        detectFormatFromBuffer(pending.data, pending.name) ??
        "pdf",
    };
  }

  console.log("[Ingest] DEV MODE - No URL specified, loading default paper");
  return {
    data: await fetchPdfFromUrl(DEV_DEFAULT_PDF_URL, onProgress),
    name: "default.pdf",
    url: DEV_DEFAULT_PDF_URL,
    format: "pdf",
  };
}

export const resolveDocumentSource = resolvePdfSource;

/**
 * Ask the background to fetch a URL into the pending store, then drain it.
 * Returns null if the hand-off failed for any reason — the caller has a
 * direct-fetch fallback.
 */
async function parkViaBackground(
  url: string,
  onStatus: (message: string, fraction?: number) => void,
): Promise<PendingRecord | null> {
  const onPdfProgress = (msg: any) => {
    if (msg?.type === "PDF_PROGRESS") {
      onStatus("Downloading document...", msg.percent / 100);
    }
  };
  chrome.runtime.onMessage.addListener(onPdfProgress);
  try {
    await chrome.runtime.sendMessage({ type: "FETCH_URL_TO_PENDING", url });
    return await consumePendingPdf();
  } catch (e) {
    console.warn("[Ingest] Background URL park failed:", e);
    return null;
  } finally {
    chrome.runtime.onMessage.removeListener(onPdfProgress);
  }
}
