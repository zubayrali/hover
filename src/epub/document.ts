import { EPUB } from "foliate-js/epub.js";
import * as CFI from "foliate-js/epubcfi.js";
import { DocEvent } from "../model/doc_events.js";
import { documentStorageKey } from "../platform/format.js";
import { sanitizeChapterMarkup } from "./sanitize.js";
import { EpubLocationMap } from "./location_map.js";
import { createZipLoader } from "./zip_loader.js";
import { EpubAnnotationStore } from "./annotation_store.js";
import { EpubSearchIndex, extractPlainTextFromMarkup } from "./search.js";

import type {
  FoliateBook,
  FoliateMetadata,
  FoliateSection,
  FoliateTocItem,
} from "foliate-js/view.js";
import type { DocumentSubscriber, IndexProgress, LoadProgress } from "../model/doc.js";
import type { DocEventName } from "../model/doc_events.js";
import type { ReaderDocument, ReaderOutlineItem } from "../model/reader_doc.js";
import type { Annotation } from "../model/annotation_data.js";
import type { EpubAnnotation, EpubAnnotationInput } from "./annotation_store.js";
import type { EpubSearchMatch } from "./search.js";

export interface EpubLoadMeta {
  name: string;
  url: string | null;
}

function formatLanguageMap(val: unknown): string {
  if (!val) return "";
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val)) {
    return val
      .map((item) => formatLanguageMap(item))
      .filter(Boolean)
      .join(", ");
  }
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if ("name" in obj) return formatLanguageMap(obj.name);
    const values = Object.values(obj);
    if (values.length > 0) return formatLanguageMap(values[0]);
  }
  return "";
}

function splitFragment(href: string): string | null {
  const hashIdx = href.indexOf("#");
  if (hashIdx === -1) return null;
  const raw = href.slice(hashIdx + 1);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function isSanitizableMime(type: unknown): boolean {
  if (typeof type !== "string") return false;
  const lower = type.toLowerCase();
  return (
    lower.includes("html") ||
    lower.includes("xhtml") ||
    lower.includes("svg")
  );
}

/**
 * EPUB document model implementing `ReaderDocument`.
 *
 * Wraps `foliate-js`'s EPUB 2/3 parser, installs defense-in-depth markup
 * sanitization on `transformTarget`, builds a character-weighted location map
 * and Hover `ReaderOutlineItem[]` tree, and tracks/revokes blob URLs on close.
 */
export class EpubDocumentModel implements ReaderDocument {
  readonly kind = "epub" as const;

  book: FoliateBook | null = null;
  outline: ReaderOutlineItem[] = [];
  locationMap = new EpubLocationMap([]);
  pageDimensions: Array<{ width: number; height: number }> = [];
  indexingState: "pending" | "running" | "complete" = "pending";
  subscribers = new Set<DocumentSubscriber>();

  #rawBytes: Uint8Array<ArrayBuffer> | null = null;
  #meta: EpubLoadMeta = { name: "book.epub", url: null };
  #sectionUrls = new Map<number, string>();
  #trackedBlobUrls = new Set<string>();
  annotationStore = new EpubAnnotationStore(this);
  searchIndex = new EpubSearchIndex();

  get isFixedLayout(): boolean {
    return this.book?.rendition?.layout === "pre-paginated";
  }

  get spineCount(): number {
    return this.book?.sections?.length ?? 0;
  }

  get numPages(): number {
    return this.locationMap.totalLocations;
  }

  get fileName(): string {
    return this.#meta.name;
  }

  get sourceUrl(): string | null {
    return this.#meta.url;
  }

  get bookSize(): number {
    return this.#rawBytes?.byteLength ?? 0;
  }

  getBook(): FoliateBook | null {
    return this.book;
  }

  getSection(spineIndex: number): FoliateSection | null {
    return this.book?.sections?.[spineIndex] ?? null;
  }

  getRawBytes(): Uint8Array<ArrayBuffer> {
    if (!this.#rawBytes) throw new Error("No EPUB document loaded");
    return this.#rawBytes;
  }

  async load(
    arrayBuffer: ArrayBuffer,
    onProgress?: (p: LoadProgress) => void,
    meta: EpubLoadMeta = { name: "book.epub", url: null },
  ): Promise<void> {
    if (!(arrayBuffer instanceof ArrayBuffer)) {
      throw new Error("EpubDocumentModel.load() requires an ArrayBuffer");
    }

    const report = (percent: number, phase: string) => {
      onProgress?.({ loaded: percent, total: 100, percent, phase });
    };

    this.#meta = meta;
    this.#rawBytes = new Uint8Array(arrayBuffer.slice(0));

    report(15, "parsing-epub");
    const loader = createZipLoader(arrayBuffer);
    const book = await new EPUB(loader).init();
    this.book = book;

    this.#installSanitizer(book);

    report(55, "building-toc");
    const sectionSizes = (book.sections ?? []).map((sec) => sec?.size ?? 0);
    this.locationMap = new EpubLocationMap(sectionSizes);
    this.pageDimensions = Array.from({ length: this.numPages }, () => ({
      width: 720,
      height: 1000,
    }));
    this.outline = this.#buildOutline(book.toc ?? []);

    report(80, "loading annotations");
    const bookKey = documentStorageKey(
      meta.name || "book.epub",
      arrayBuffer.byteLength,
      meta.url,
    );
    await this.annotationStore.load(bookKey);

    report(95, "complete");
  }

  #installSanitizer(book: FoliateBook) {
    book.transformTarget?.addEventListener("data", (event: Event) => {
      const detail = (event as CustomEvent)?.detail;
      if (!detail) return;
      const mime = detail.type;
      if (!isSanitizableMime(mime)) return;
      const prev = detail.data;
      detail.data = Promise.resolve(prev).then((resolved: unknown) => {
        if (typeof resolved === "string") {
          return sanitizeChapterMarkup(resolved);
        }
        return resolved;
      });
    });
  }

  #buildOutline(items: FoliateTocItem[]): ReaderOutlineItem[] {
    let counter = 0;
    const convert = (list: FoliateTocItem[]): ReaderOutlineItem[] => {
      const out: ReaderOutlineItem[] = [];
      for (const item of list) {
        const title = (item.label ?? "").trim();
        if (!title) continue;
        let spineIndex = 0;
        let fragment: string | null = null;
        if (item.href && this.book) {
          fragment = splitFragment(item.href);
          try {
            const resolved = this.book.resolveHref(item.href);
            if (resolved && Number.isInteger(resolved.index)) {
              spineIndex = Math.max(
                0,
                Math.min(Math.max(0, this.spineCount - 1), resolved.index),
              );
            }
          } catch {
            // Leave spineIndex at 0 if href is external or malformed.
          }
        }
        const location = this.locationMap.locationFor(spineIndex, 0);
        out.push({
          id: `epub-toc-${++counter}`,
          title,
          pageIndex: Math.max(0, location - 1),
          left: 0,
          top: 0,
          href: item.href,
          spineIndex,
          fragment,
          children: item.subitems?.length ? convert(item.subitems) : [],
        });
      }
      return out;
    };
    return convert(items);
  }

  async loadSectionUrl(spineIndex: number): Promise<string> {
    const existing = this.#sectionUrls.get(spineIndex);
    if (existing) return existing;
    const section = this.getSection(spineIndex);
    if (!section) throw new Error(`Invalid EPUB spine index: ${spineIndex}`);
    const url = await section.load();
    if (url.startsWith("blob:")) {
      this.#trackedBlobUrls.add(url);
    }
    this.#sectionUrls.set(spineIndex, url);
    return url;
  }

  unloadSection(spineIndex: number): void {
    const section = this.getSection(spineIndex);
    section?.unload();
    const url = this.#sectionUrls.get(spineIndex);
    if (url) {
      this.#sectionUrls.delete(spineIndex);
      this.#trackedBlobUrls.delete(url);
    }
  }

  resolveHref(
    href: string,
  ): { spineIndex: number; anchor: (doc: Document) => Element | Range | null } | null {
    if (!this.book || !href) return null;
    try {
      const resolved = this.book.resolveHref(href);
      if (!resolved || !Number.isInteger(resolved.index)) return null;
      return {
        spineIndex: resolved.index,
        anchor: resolved.anchor,
      };
    } catch {
      return null;
    }
  }

  resolveCfi(
    cfi: string,
  ): { spineIndex: number; anchor: (doc: Document) => Element | Range | null } | null {
    if (!this.book || !cfi) return null;
    try {
      const resolved = this.book.resolveCFI?.(cfi);
      if (!resolved || !Number.isInteger(resolved.index)) return null;
      return {
        spineIndex: resolved.index,
        anchor: resolved.anchor,
      };
    } catch {
      return null;
    }
  }

  getCfiFromRange(spineIndex: number, range: Range): string {
    if (this.book?.getCFI) {
      try {
        return this.book.getCFI(spineIndex, range);
      } catch {
        // Fall through to synthetic section CFI.
      }
    }
    const base = CFI.fake.fromIndex(spineIndex);
    try {
      return CFI.joinIndir(base, CFI.fromRange(range));
    } catch {
      return base;
    }
  }

  async buildIndex(onProgress?: (p: IndexProgress) => void): Promise<void> {
    if (this.indexingState !== "pending") return;
    this.indexingState = "running";

    try {
      const total = this.spineCount;
      const indexed: Array<{
        spineIndex: number;
        pageNumber: number;
        text: string;
      }> = [];

      for (let i = 0; i < total; i++) {
        const sec = this.getSection(i);
        let text = "";
        if (sec) {
          try {
            const doc = await sec.createDocument();
            text = doc?.body?.textContent ?? doc?.documentElement?.textContent ?? "";
          } catch {
            try {
              const url = await this.loadSectionUrl(i);
              const raw = await (await fetch(url)).text();
              text = extractPlainTextFromMarkup(raw);
            } catch {}
          }
        }
        indexed.push({
          spineIndex: i,
          pageNumber: this.locationMap.locationFor(i, 0),
          text,
        });
        if (onProgress && total > 0) {
          onProgress({
            percent: Math.round(((i + 1) / total) * 95),
            phase: "indexing text",
          });
        }
        if (i % 5 === 4) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      this.searchIndex.build(indexed);
      this.indexingState = "complete";
      onProgress?.({ percent: 100, phase: "complete" });
      this.notify(DocEvent.INDEX_READY);
    } catch (err) {
      console.warn("[Epub] Error building search index:", err);
      this.indexingState = "complete";
      this.notify(DocEvent.INDEX_READY);
    }
  }

  search(
    query: string,
    range?: { fromPage?: number; toPage?: number },
  ): EpubSearchMatch[] {
    return this.searchIndex.search(query, range);
  }

  async getDocumentTitle(): Promise<string | null> {
    const title = formatLanguageMap(this.book?.metadata?.title);
    return title || null;
  }

  async getDisplayMetadata(): Promise<Record<string, string>> {
    const meta: FoliateMetadata = this.book?.metadata ?? {};
    const out: Record<string, string> = {};
    const add = (label: string, value: string) => {
      if (value) out[label] = value;
    };
    add("Title", formatLanguageMap(meta.title));
    add("Author", formatLanguageMap(meta.author));
    add("Publisher", formatLanguageMap(meta.publisher));
    add("Language", formatLanguageMap(meta.language));
    add("Published", formatLanguageMap(meta.published));
    add("Identifier", formatLanguageMap(meta.identifier));
    add("Chapters", String(this.spineCount));
    add("Layout", this.isFixedLayout ? "Fixed-layout" : "Reflowable");
    add("Description", formatLanguageMap(meta.description));
    return out;
  }

  subscribe(subscriber: DocumentSubscriber): void {
    this.subscribers.add(subscriber);
  }

  unsubscribe(subscriber: DocumentSubscriber): void {
    this.subscribers.delete(subscriber);
  }

  notify(event: DocEventName, data?: Record<string, any>): void {
    for (const subscriber of this.subscribers) {
      subscriber.onDocumentChange?.(event, data);
    }
  }

  getAllAnnotations(): Annotation[] {
    return this.annotationStore.toReaderAnnotations((spineIndex) =>
      this.locationMap.locationFor(spineIndex, 0),
    );
  }

  getAllEpubAnnotations(): EpubAnnotation[] {
    return this.annotationStore.getAllAnnotations();
  }

  getEpubAnnotation(id: string): EpubAnnotation | null {
    return this.annotationStore.getAnnotation(id);
  }

  getEpubAnnotationsForSection(spineIndex: number): EpubAnnotation[] {
    return this.annotationStore.getAnnotationsForSection(spineIndex);
  }

  async addEpubAnnotation(input: EpubAnnotationInput): Promise<EpubAnnotation> {
    return this.annotationStore.addAnnotation(input);
  }

  hasAnnotations(): boolean {
    return this.annotationStore.hasAnnotations();
  }

  async updateAnnotation(id: string, updates: any): Promise<EpubAnnotation | null> {
    return this.annotationStore.updateAnnotation(id, updates);
  }

  async deleteAnnotation(id: string): Promise<boolean> {
    return this.annotationStore.deleteAnnotation(id);
  }

  async deleteAnnotationComment(id: string): Promise<EpubAnnotation | null> {
    return this.annotationStore.deleteAnnotationComment(id);
  }

  async exportAnnotationsMarkdown(): Promise<string> {
    const title = (await this.getDocumentTitle()) || this.fileName;
    return this.annotationStore.exportAsMarkdown(title);
  }

  async exportAnnotationsJson(): Promise<string> {
    const title = (await this.getDocumentTitle()) || this.fileName;
    return this.annotationStore.exportAsJson(title);
  }

  async close(): Promise<void> {
    if (this.book) {
      try {
        this.book.destroy?.();
      } catch (err) {
        console.warn("[Epub] Error destroying book:", err);
      }
      this.book = null;
    }
    for (const url of this.#trackedBlobUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
    this.#trackedBlobUrls.clear();
    this.#sectionUrls.clear();
    this.annotationStore.clear();
    this.searchIndex.clear();
    this.#rawBytes = null;
    this.outline = [];
    this.subscribers.clear();
  }
}
