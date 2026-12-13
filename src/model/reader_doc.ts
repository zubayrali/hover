import type { DocumentFormat } from "../platform/format.js";
import type { DocumentSubscriber } from "./doc.js";
import type { DocEventName } from "./doc_events.js";
import type { OutlineItem } from "../analysis/outline_builder.js";
import type { Annotation } from "./annotation_data.js";

/**
 * Outline node shared by PDF and EPUB. EPUB entries additionally carry
 * `href`, `spineIndex`, and `fragment` so navigation can jump to exact anchors
 * without relying on PDF point coordinates.
 */
export interface ReaderOutlineItem extends OutlineItem {
  href?: string;
  spineIndex?: number;
  fragment?: string | null;
  children: ReaderOutlineItem[];
}

/**
 * Minimal shared document contract consumed by Hover's chrome
 * (`SplitWindowManager`, `FloatingToolbar`, `NavigationTree`, `ProgressBar`,
 * `SearchController`, `FileMenu`, `ReadingPositionPersistence`).
 */
export interface ReaderDocument {
  readonly kind: DocumentFormat;
  readonly numPages: number;
  readonly outline: ReaderOutlineItem[];
  readonly indexingState: "pending" | "running" | "complete";
  readonly pageDimensions: Array<{ width: number; height: number }>;

  subscribe(subscriber: DocumentSubscriber): void;
  unsubscribe(subscriber: DocumentSubscriber): void;
  notify(event: DocEventName, data?: Record<string, any>): void;

  getDocumentTitle(): Promise<string | null>;
  getDisplayMetadata(): Promise<Record<string, string>>;

  getAllAnnotations(): Annotation[];
  hasAnnotations(): boolean;
  updateAnnotation(id: string, updates: any): Promise<any>;
  deleteAnnotation(id: string): Promise<any>;
  deleteAnnotationComment(id: string): Promise<any>;

  close(): Promise<void>;
}
