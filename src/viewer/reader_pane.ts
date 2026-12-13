import type { DocumentFormat } from "../platform/format.js";
import type { ReaderDocument, ReaderOutlineItem } from "../model/reader_doc.js";
import type { PaneControls } from "../ui/controls/pane_controls.js";
import type { ScrollBackButton } from "../ui/controls/scroll_back_button.js";
import type { SpreadMode } from "./spread_layout.js";
import type { EpubSearchMatch } from "../epub/search.js";

export type SplitPaneSeed =
  | {
      kind: "pdf";
      scale: number;
      scrollTop: number;
      scrollLeft: number;
    }
  | {
      kind: "epub";
      cfi: string | null;
      spineIndex: number;
      fraction: number;
    };

/**
 * Shared pane interface implemented by both `ViewerPane` (PDF) and
 * `EpubPane` (EPUB) so `SplitWindowManager` and Hover's controls can drive
 * either format uniformly.
 */
export interface ReaderPane {
  readonly kind: DocumentFormat;
  readonly id: string;
  readonly document: ReaderDocument;
  readonly paneEl: HTMLElement;
  readonly scroller: HTMLElement;
  readonly controls: PaneControls;
  readonly scrollBack: ScrollBackButton;

  scale: number;
  rotation: number;
  spreadMode: SpreadMode;
  handMode: boolean;

  onAnnotationClick: ((annotationId: string) => void) | null;
  editAnnotationComment: ((annotationId: string) => void) | null;
  deleteAnnotationComment: ((annotationId: string) => void) | null;
  selectAnnotation: ((annotationId: string) => void) | null;

  initialize(initialScaleOrSeed?: number | SplitPaneSeed): Promise<void>;
  destroy(): void;

  getCurrentPage(): number;
  getProgress(): number;

  scrollToTop(): void;
  scrollToBottom(): void;
  scrollToPage(pageNumber: number): void;
  scrollToRelative(delta: number): void;
  scrollBy(dx: number, dy: number): void;

  navigateToOutlineItem(item: ReaderOutlineItem): void;
  navigateToAnnotation(annotationId: string): void;

  zoom(delta: number): void;
  zoomAt?(scale: number, focusX: number, focusY: number): void;
  fit(mode?: number, target?: number): number;
  spread(): SpreadMode;
  rotate(): void;
  resetRotation(): void;
  setHandMode(on: boolean): void;
  refreshAllPages(): Promise<void> | void;

  captureSplitSeed(): SplitPaneSeed;
  applySplitSeed(seed: SplitPaneSeed): void;

  /** Optional EPUB search highlight hooks. */
  setSearchHighlights?(matches: EpubSearchMatch[], focusedId: string | null): void;
  focusSearchMatch?(match: EpubSearchMatch): Promise<void> | void;
  clearSearchHighlights?(): void;
}
