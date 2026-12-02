import {
  anchoredScroll,
  captureAnchor,
  clampScale,
  pageBox,
} from "./zoom_anchor.js";
import {
  readLastReadingPosition,
  saveLastReadingPosition,
} from "../platform/ingest.js";
import { isRestorableReadingPosition } from "./reading_position_state.js";

import type { ReadingPosition } from "../platform/ingest.js";
import type { SplitWindowManager } from "./window_manager.js";
import type { ViewerPane } from "./viewpane.js";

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
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  #lastPane: ViewerPane | null = null;
  #destroyed = false;

  constructor(
    wm: SplitWindowManager,
    documentName: string,
    documentSize: number,
  ) {
    this.#wm = wm;
    this.#documentName = documentName;
    this.#documentSize = documentSize;
  }

  async initialize() {
    await this.#restore();
    document.addEventListener("scroll", this.#onScroll, true);
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    window.addEventListener("pagehide", this.#onPageHide);
  }

  destroy() {
    this.#destroyed = true;
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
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

  #scheduleSave(pane: ViewerPane) {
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

  #capture(pane: ViewerPane): ReadingPosition | null {
    const { scroller } = pane;
    const focusX = scroller.clientWidth / 2;
    const focusY = scroller.clientHeight / 2;
    const anchor = captureAnchor(
      pane.pages.map((page) => pageBox(page.wrapper, pane.stage)),
      scroller.scrollLeft + focusX,
      scroller.scrollTop + focusY,
    );
    if (!anchor) return null;

    return {
      documentName: this.#documentName,
      documentSize: this.#documentSize,
      pageIndex: anchor.index,
      fx: anchor.fx,
      fy: anchor.fy,
      scale: pane.zoomController.targetScale,
      updatedAt: Date.now(),
    };
  }

  async #save(pane: ViewerPane) {
    if (this.#destroyed || !this.#wm.panes.includes(pane)) return;
    const position = this.#capture(pane);
    if (!position) return;
    try {
      await saveLastReadingPosition(position);
    } catch (error) {
      console.warn("[ReadingPosition] Failed to save:", error);
    }
  }

  async #restore() {
    let saved: ReadingPosition | null = null;
    try {
      saved = await readLastReadingPosition();
    } catch (error) {
      console.warn("[ReadingPosition] Failed to read saved position:", error);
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

    const pane = this.#wm.panes[0];
    if (!pane || saved.pageIndex >= pane.pages.length) return;

    const scale = clampScale(saved.scale);
    if (scale !== pane.scale) {
      pane.scale = scale;
      pane.refreshAllPages();
      pane.controls.updateZoomDisplay();
    }

    await afterTwoFrames();

    const page = pane.pages[saved.pageIndex];
    if (!page) return;
    const focusX = pane.scroller.clientWidth / 2;
    const focusY = pane.scroller.clientHeight / 2;
    const { left, top } = anchoredScroll(
      pageBox(page.wrapper, pane.stage),
      { index: saved.pageIndex, fx: saved.fx, fy: saved.fy },
      focusX,
      focusY,
    );
    pane.scroller.scrollLeft = left;
    pane.scroller.scrollTop = top;
    pane.renderScheduler.renderVisible();
  }
}
