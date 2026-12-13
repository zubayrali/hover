import {
  anchoredScroll,
  captureAnchor,
  clampScale,
  pageBox,
} from "./zoom_anchor.js";
import {
  documentStorageKey,
  readDocumentReadingPosition,
  readLastReadingPosition,
  saveDocumentReadingPosition,
  saveLastReadingPosition,
} from "../platform/ingest.js";
import { updateLibraryDocumentMeta } from "../platform/library_store.js";
import {
  isRestorableEpubReadingPosition,
  isRestorableReadingPosition,
} from "./reading_position_state.js";

import type {
  EpubReadingPosition,
  PdfReadingPosition,
  ReadingPosition,
} from "../platform/ingest.js";
import type { SplitWindowManager } from "./window_manager.js";
import type { ViewerPane } from "./viewpane.js";
import type { EpubPane } from "./epub_pane.js";
import type { ReaderPane } from "./reader_pane.js";

const SAVE_DEBOUNCE_MS = 200;

function afterTwoFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

export class ReadingPositionPersistence {
  #wm: SplitWindowManager;
  #documentName: string;
  #documentSize: number;
  #docKey: string;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  #lastPane: ReaderPane | null = null;
  #epubUnsubscribes: Array<() => void> = [];
  #destroyed = false;

  constructor(
    wm: SplitWindowManager,
    documentName: string,
    documentSize: number,
  ) {
    this.#wm = wm;
    this.#documentName = documentName;
    this.#documentSize = documentSize;
    this.#docKey = documentStorageKey(documentName, documentSize, null);
  }

  async initialize() {
    await this.#restore();
    document.addEventListener("scroll", this.#onScroll, true);
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    window.addEventListener("pagehide", this.#onPageHide);

    if (this.#wm.document.kind === "epub") {
      for (const pane of this.#wm.panes) {
        if (pane.kind === "epub") {
          const epubPane = pane as EpubPane;
          const unsub = epubPane.onLocationChange(() => {
            this.#lastPane = epubPane;
            this.#scheduleSave(epubPane);
          });
          this.#epubUnsubscribes.push(unsub);
        }
      }
    }
  }

  destroy() {
    this.#destroyed = true;
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    for (const unsub of this.#epubUnsubscribes) unsub();
    this.#epubUnsubscribes = [];
    document.removeEventListener("scroll", this.#onScroll, true);
    document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    window.removeEventListener("pagehide", this.#onPageHide);
  }

  #onScroll = (event: Event) => {
    const pane = this.#wm.panes.find((p) => p.scroller === event.target);
    if (!pane) return;
    this.#lastPane = pane;
    this.#scheduleSave(pane);
  };

  #onVisibilityChange = () => {
    if (document.visibilityState === "hidden") this.#flushSave();
  };

  #onPageHide = () => {
    this.#flushSave();
  };

  #scheduleSave(pane: ReaderPane) {
    if (this.#destroyed) return;
    if (this.#saveTimer !== null) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      void this.#save(pane);
    }, SAVE_DEBOUNCE_MS);
  }

  #flushSave() {
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    const pane =
      this.#lastPane && this.#wm.panes.includes(this.#lastPane)
        ? this.#lastPane
        : (this.#wm.activePane ?? this.#wm.panes[0]);
    if (pane) void this.#save(pane);
  }

  #capture(pane: ReaderPane): ReadingPosition | null {
    if (pane.kind === "epub") {
      const epubPane = pane as EpubPane;
      const loc = epubPane.captureEpubLocation();
      const cfi = loc.cfi || `spine:${loc.spineIndex}:${loc.fraction.toFixed(4)}`;
      const pos: EpubReadingPosition = {
        kind: "epub",
        documentName: this.#documentName,
        documentSize: this.#documentSize,
        cfi,
        spineIndex: loc.spineIndex,
        fraction: loc.fraction,
        updatedAt: Date.now(),
      };
      return pos;
    }

    const pdfPane = pane as unknown as ViewerPane;
    const { scroller } = pdfPane;
    const focusX = scroller.clientWidth / 2;
    const focusY = scroller.clientHeight / 2;
    const anchor = captureAnchor(
      pdfPane.pages.map((page) => pageBox(page.wrapper, pdfPane.stage)),
      scroller.scrollLeft + focusX,
      scroller.scrollTop + focusY,
    );
    if (!anchor) return null;

    const pos: PdfReadingPosition = {
      kind: "pdf",
      documentName: this.#documentName,
      documentSize: this.#documentSize,
      pageIndex: anchor.index,
      fx: anchor.fx,
      fy: anchor.fy,
      scale: pdfPane.zoomController.targetScale,
      updatedAt: Date.now(),
    };
    return pos;
  }

  async #save(pane: ReaderPane) {
    if (this.#destroyed || !this.#wm.panes.includes(pane)) return;
    const position = this.#capture(pane);
    if (!position) return;

    const progress = pane.getProgress();
    const total = Math.max(1, this.#wm.document.numPages);
    const current = Math.max(1, Math.min(total, pane.getCurrentPage()));
    const progressLabel =
      pane.kind === "epub"
        ? `${Math.round(progress * 100)}%`
        : `Page ${current} of ${total}`;

    try {
      await Promise.all([
        saveDocumentReadingPosition(this.#docKey, position),
        saveLastReadingPosition(position),
        updateLibraryDocumentMeta(this.#docKey, { progress, progressLabel }),
      ]);
    } catch (error) {
      console.warn("[ReadingPosition] Failed to save:", error);
    }
  }

  async #readBestSavedPosition(): Promise<ReadingPosition | null> {
    try {
      const perDoc = await readDocumentReadingPosition(this.#docKey);
      if (perDoc) return perDoc;
      return await readLastReadingPosition();
    } catch (error) {
      console.warn("[ReadingPosition] Failed to read saved position:", error);
      return null;
    }
  }

  async #restore() {
    const saved = await this.#readBestSavedPosition();
    if (!saved) return;

    const pane = this.#wm.panes[0];
    if (!pane) return;

    if (pane.kind === "epub") {
      if (
        !isRestorableEpubReadingPosition(
          saved,
          this.#documentName,
          this.#documentSize,
        )
      ) {
        return;
      }
      const epubPane = pane as EpubPane;
      await afterTwoFrames();
      const cfi = saved.cfi.startsWith("spine:") ? null : saved.cfi;
      await epubPane.restoreEpubLocation({
        cfi,
        spineIndex: saved.spineIndex,
        fraction: saved.fraction,
      });
      return;
    }

    if (
      !isRestorableReadingPosition(
        saved,
        this.#documentName,
        this.#documentSize,
      )
    ) {
      return;
    }

    const pdfPane = pane as unknown as ViewerPane;
    if (saved.pageIndex >= pdfPane.pages.length) return;

    const scale = clampScale(saved.scale);
    if (scale !== pdfPane.scale) {
      pdfPane.scale = scale;
      pdfPane.refreshAllPages();
      pdfPane.controls.updateZoomDisplay();
    }

    await afterTwoFrames();

    const page = pdfPane.pages[saved.pageIndex];
    if (!page) return;
    const focusX = pdfPane.scroller.clientWidth / 2;
    const focusY = pdfPane.scroller.clientHeight / 2;
    const { left, top } = anchoredScroll(
      pageBox(page.wrapper, pdfPane.stage),
      { index: saved.pageIndex, fx: saved.fx, fy: saved.fy },
      focusX,
      focusY,
    );
    pdfPane.scroller.scrollLeft = left;
    pdfPane.scroller.scrollTop = top;
    pdfPane.renderScheduler.renderVisible();
  }
}
