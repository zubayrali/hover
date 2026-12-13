import { DocEvent } from "../model/doc_events.js";

import type { DocEventName } from "../model/doc_events.js";
import type { Annotation, AnnotationColorName } from "../model/annotation_data.js";

export interface EpubAnnotation {
  id: string;
  type: "highlight" | "underline";
  color: AnnotationColorName;
  cfi: string;
  spineIndex: number;
  text: string;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EpubAnnotationInput {
  type: "highlight" | "underline";
  color: AnnotationColorName;
  cfi: string;
  spineIndex: number;
  text: string;
  comment?: string | null;
}

export interface EpubAnnotationNotifier {
  notify(event: DocEventName, data?: Record<string, any>): void;
}

const DB_NAME = "hover-epub-annotations";
const STORE_NAME = "books";

export const EPUB_ANNOTATION_COLOR_HEX: Record<AnnotationColorName, string> = {
  black: "#222222",
  yellow: "#FFB300",
  red: "#E53935",
  blue: "#1E88E5",
  green: "#43A047",
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readBookAnnotations(bookKey: string): Promise<EpubAnnotation[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(bookKey);
    tx.oncomplete = () => {
      db.close();
      resolve(Array.isArray(req.result) ? req.result : []);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function writeBookAnnotations(
  bookKey: string,
  items: EpubAnnotation[],
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(items, bookKey);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * IndexedDB-backed CFI annotation store for EPUB documents.
 */
export class EpubAnnotationStore {
  #notifier: EpubAnnotationNotifier | null;
  #bookKey: string | null = null;
  #items = new Map<string, EpubAnnotation>();

  constructor(notifier: EpubAnnotationNotifier | null = null) {
    this.#notifier = notifier;
  }

  async load(bookKey: string): Promise<void> {
    this.#bookKey = bookKey;
    this.#items.clear();
    try {
      const stored = await readBookAnnotations(bookKey);
      for (const item of stored) {
        if (item?.id) this.#items.set(item.id, item);
      }
    } catch (err) {
      console.warn("[EpubAnnotations] Failed to load from IndexedDB:", err);
    }
  }

  async #persist(): Promise<void> {
    if (!this.#bookKey) return;
    try {
      await writeBookAnnotations(this.#bookKey, Array.from(this.#items.values()));
    } catch (err) {
      console.warn("[EpubAnnotations] Failed to persist to IndexedDB:", err);
    }
  }

  async addAnnotation(input: EpubAnnotationInput): Promise<EpubAnnotation> {
    const now = new Date().toISOString();
    const record: EpubAnnotation = {
      id: `epub-annot-${crypto.randomUUID()}`,
      type: input.type,
      color: input.color,
      cfi: input.cfi,
      spineIndex: input.spineIndex,
      text: input.text,
      comment: input.comment ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.#items.set(record.id, record);
    await this.#persist();
    this.#notifier?.notify(DocEvent.ANNOTATION_ADDED, { annotation: record });
    return record;
  }

  async updateAnnotation(
    id: string,
    updates: Partial<Pick<EpubAnnotation, "color" | "type" | "comment">>,
  ): Promise<EpubAnnotation | null> {
    const existing = this.#items.get(id);
    if (!existing) return null;
    const updated: EpubAnnotation = {
      ...existing,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.#items.set(id, updated);
    await this.#persist();
    this.#notifier?.notify(DocEvent.ANNOTATION_UPDATED, { annotation: updated });
    return updated;
  }

  async deleteAnnotationComment(id: string): Promise<EpubAnnotation | null> {
    return this.updateAnnotation(id, { comment: null });
  }

  async deleteAnnotation(id: string): Promise<boolean> {
    if (!this.#items.has(id)) return false;
    this.#items.delete(id);
    await this.#persist();
    this.#notifier?.notify(DocEvent.ANNOTATION_DELETED, { annotationId: id });
    return true;
  }

  getAnnotation(id: string): EpubAnnotation | null {
    return this.#items.get(id) ?? null;
  }

  getAnnotationsForSection(spineIndex: number): EpubAnnotation[] {
    const out: EpubAnnotation[] = [];
    for (const item of this.#items.values()) {
      if (item.spineIndex === spineIndex) out.push(item);
    }
    return out;
  }

  getAllAnnotations(): EpubAnnotation[] {
    return Array.from(this.#items.values()).sort(
      (a, b) => a.spineIndex - b.spineIndex || a.createdAt.localeCompare(b.createdAt),
    );
  }

  hasAnnotations(): boolean {
    return this.#items.size > 0;
  }

  /**
   * Project EPUB annotations into Hover's shared `Annotation` shape so
   * `NavigationTree`, `CommentDisplay`, and `CommentInput` work uniformly.
   */
  toReaderAnnotations(pageNumberForSpine: (spineIndex: number) => number): Annotation[] {
    return this.getAllAnnotations().map((item) => ({
      id: item.id,
      type: item.type,
      color: item.color,
      pageRanges: [
        {
          pageNumber: pageNumberForSpine(item.spineIndex),
          rects: [
            { leftRatio: 0, topRatio: 0, widthRatio: 1, heightRatio: 0.02 },
          ],
          text: item.text,
        },
      ],
      comment: item.comment,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));
  }

  exportAsMarkdown(bookTitle: string): string {
    const lines: string[] = [`# ${bookTitle} — Highlights & Notes`, ""];
    for (const item of this.getAllAnnotations()) {
      const label = item.type === "underline" ? "Underline" : "Highlight";
      lines.push(`- **[${label} · ${item.color}]**`);
      if (item.text.trim()) {
        for (const row of item.text.trim().split(/\r?\n/)) {
          lines.push(`  > ${row}`);
        }
      }
      if (item.comment?.trim()) {
        lines.push(`  - Note: ${item.comment.trim()}`);
      }
      lines.push("");
    }
    return lines.join("\n").trim() + "\n";
  }

  exportAsJson(bookTitle: string): string {
    return JSON.stringify(
      {
        title: bookTitle,
        exportedAt: new Date().toISOString(),
        annotations: this.getAllAnnotations(),
      },
      null,
      2,
    );
  }

  clear(): void {
    this.#items.clear();
    this.#bookKey = null;
  }
}
