import { PaneControls } from "../ui/controls/pane_controls.js";
import { ScrollBackButton } from "../ui/controls/scroll_back_button.js";
import { FootnotePopup } from "../ui/controls/footnote_popup.js";
import {
  Config,
  normalizeEpubTypography,
} from "../ui/settings/config.js";
import { ANNOTATION_EVENTS } from "../model/doc_events.js";
import { ContinuousEpubRenderer } from "../epub/continuous_renderer.js";
import { PaginatedEpubRenderer } from "../epub/paginated_renderer.js";
import { EpubAnnotationController } from "../epub/annotation_controller.js";

import type { EpubDocumentModel } from "../epub/document.js";
import type { EpubFlowMode, EpubTypography } from "../ui/settings/config.js";
import type { DocEventName } from "../model/doc_events.js";
import type { ReaderOutlineItem } from "../model/reader_doc.js";
import type { ReaderPane, SplitPaneSeed } from "./reader_pane.js";
import type { SpreadMode } from "./spread_layout.js";
import type {
  EpubCapturedLocation,
  EpubFlowRenderer,
} from "../epub/continuous_renderer.js";
import type { EpubSearchMatch } from "../epub/search.js";

export interface EpubPaneOptions {
  id?: string;
}

const WIDTH_PRESETS = [640, 760, 920];

function flowToSpreadMode(flow: EpubFlowMode): SpreadMode {
  if (flow === "paginated-single") return 1;
  if (flow === "paginated-spread") return 2;
  return 0;
}

function spreadModeToFlow(mode: SpreadMode): EpubFlowMode {
  if (mode === 1) return "paginated-single";
  if (mode === 2) return "paginated-spread";
  return "continuous";
}

/**
 * EPUB viewer pane implementing Hover's shared `ReaderPane` interface.
 *
 * Hosts either `ContinuousEpubRenderer` (default whole-book vertical scroll)
 * or `PaginatedEpubRenderer` (1-page / 2-page spread or fixed-layout),
 * preserving the exact EPUB CFI across mode switches, typography changes,
 * and split-screen operations.
 */
export class EpubPane implements ReaderPane {
  readonly kind = "epub" as const;
  document: EpubDocumentModel;
  paneEl: HTMLElement;
  scroller!: HTMLDivElement;
  stage!: HTMLDivElement;
  id: string;

  scale = 1;
  rotation = 0;
  spreadMode: SpreadMode = 0;
  handMode = false;

  controls: PaneControls;
  scrollBack: ScrollBackButton;

  onAnnotationClick: ((annotationId: string) => void) | null = null;
  editAnnotationComment: ((annotationId: string) => void) | null = null;
  deleteAnnotationComment: ((annotationId: string) => void) | null = null;
  selectAnnotation: ((annotationId: string) => void) | null = null;

  #renderer: EpubFlowRenderer | null = null;
  #annotationController: EpubAnnotationController;
  #footnotePopup = new FootnotePopup();
  #typography: EpubTypography;
  #isNightMode: boolean;
  #currentLocation: EpubCapturedLocation = {
    cfi: null,
    spineIndex: 0,
    fraction: 0,
  };
  #unsubscribeConfig: (() => void) | null = null;
  #nightModeObserver: MutationObserver | null = null;
  #searchMatches: EpubSearchMatch[] = [];
  #focusedMatchId: string | null = null;
  #onLocationListeners = new Set<(loc: EpubCapturedLocation) => void>();
  #destroyed = false;

  constructor(
    documentModel: EpubDocumentModel,
    paneEl: HTMLElement,
    options: EpubPaneOptions = {},
  ) {
    this.document = documentModel;
    this.paneEl = paneEl;
    this.id = options.id || crypto.randomUUID();
    this.#typography = normalizeEpubTypography(Config.get("epub_typography"));
    this.#isNightMode = document.body.classList.contains("night-mode");
    this.spreadMode = this.document.isFixedLayout
      ? 1
      : flowToSpreadMode(this.#typography.flow);

    this.#annotationController = new EpubAnnotationController(this.document);

    this.controls = new PaneControls({
      paneEl: this.paneEl,
      getScroller: () => this.scroller,
      getPageCount: () => this.document.numPages,
      getCurrentPage: () => this.getCurrentPage(),
      getScale: () => this.scale,
      getHandMode: () => this.handMode,
      zoom: (delta) => this.zoom(delta),
      fit: (mode, target) => this.fit(mode, target),
      setHandMode: (on) => this.setHandMode(on),
      scrollToRelative: (delta) => this.scrollToRelative(delta),
    });
    this.scrollBack = new ScrollBackButton({
      paneEl: this.paneEl,
      getScroller: () => this.scroller,
    });

    this.editAnnotationComment = (annotationId) => {
      this.#annotationController.editComment(annotationId);
    };
    this.deleteAnnotationComment = (annotationId) => {
      void this.document.deleteAnnotationComment(annotationId);
    };
    this.selectAnnotation = (annotationId) => {
      this.navigateToAnnotation(annotationId);
    };

    this.document.subscribe(this);
  }

  async initialize(initialSeed?: number | SplitPaneSeed): Promise<void> {
    this.scroller = document.createElement("div");
    this.scroller.className = "pane-scroll-area epub-scroll-area";
    this.stage = document.createElement("div");
    this.stage.className = "epub-stage-host";
    this.scroller.appendChild(this.stage);
    this.paneEl.appendChild(this.scroller);

    this.controls.bindScrollEvents();
    this.scale = this.document.isFixedLayout
      ? 1
      : this.#typography.fontSize / 18;

    await this.#mountActiveRenderer();

    if (initialSeed && typeof initialSeed === "object" && initialSeed.kind === "epub") {
      await this.restoreEpubLocation(initialSeed);
    }

    this.#unsubscribeConfig = Config.subscribe("epub_typography", (raw) => {
      if (this.#destroyed) return;
      const next = normalizeEpubTypography(raw);
      const prevFlow = this.#typography.flow;
      this.#typography = next;
      if (!this.document.isFixedLayout) {
        this.scale = next.fontSize / 18;
        this.controls.updateZoomDisplay();
      }
      if (!this.document.isFixedLayout && next.flow !== prevFlow) {
        void this.setFlowMode(next.flow);
      } else {
        this.#renderer?.applyTheme(next, this.#isNightMode);
      }
    });

    this.#nightModeObserver = new MutationObserver(() => {
      const night = document.body.classList.contains("night-mode");
      if (night !== this.#isNightMode) {
        this.#isNightMode = night;
        this.#renderer?.applyTheme(this.#typography, this.#isNightMode);
      }
    });
    this.#nightModeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  onLocationChange(cb: (loc: EpubCapturedLocation) => void): () => void {
    this.#onLocationListeners.add(cb);
    return () => this.#onLocationListeners.delete(cb);
  }

  async #mountActiveRenderer(): Promise<void> {
    this.#renderer?.destroy();
    this.#renderer = null;

    const isPaginated = this.document.isFixedLayout || this.spreadMode !== 0;
    this.paneEl.classList.toggle("epub-paginated-mode", isPaginated);

    const host = {
      onLocationChange: (loc: EpubCapturedLocation) => {
        this.#currentLocation = loc;
        this.#notifyLocationChanged();
      },
      onSelect: (payload: any) => {
        this.#annotationController.handleSelection(payload);
      },
      onClearSelection: () => {
        this.#annotationController.handleClearSelection();
      },
      onInternalLink: (href: string, fromSpine: number) => {
        this.#recordScrollBack();
        void this.#renderer?.goToHref(href, fromSpine);
      },
      onFootnoteLink: (href: string, anchorRect: DOMRect, fromSpine: number) => {
        void this.#openFootnotePreview(href, anchorRect, fromSpine);
      },
      onAnnotationClick: (annotationId: string, ev: MouseEvent) => {
        this.#annotationController.handleAnnotationClick(annotationId, ev);
      },
      onFocusPane: () => {
        this.paneEl.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      },
    };

    if (isPaginated) {
      const cols: 1 | 2 = this.spreadMode === 2 ? 2 : 1;
      this.#renderer = new PaginatedEpubRenderer(
        this.document,
        this.#typography,
        this.#isNightMode,
        cols,
        host,
      );
    } else {
      this.#renderer = new ContinuousEpubRenderer(
        this.document,
        this.#typography,
        this.#isNightMode,
        host,
      );
    }

    await this.#renderer.mount(this.stage, this.scroller);
    if (this.#searchMatches.length > 0) {
      this.#renderer.setSearchMatches(this.#searchMatches, this.#focusedMatchId);
    }
  }

  #notifyLocationChanged(): void {
    this.controls.notifyLocationUpdate(this.getProgress());
    for (const cb of this.#onLocationListeners) {
      try {
        cb(this.#currentLocation);
      } catch {}
    }
  }

  #recordScrollBack(): void {
    const prev = this.captureEpubLocation();
    const prevLoc = this.getCurrentPage();
    this.scrollBack.show(this.scroller.scrollTop, prevLoc, {
      label: `Back to loc ${prevLoc}`,
      onBack: () => {
        void this.restoreEpubLocation(prev);
      },
    });
  }

  async #openFootnotePreview(
    href: string,
    anchorRect: DOMRect,
    fromSpine: number,
  ): Promise<void> {
    let resolvedHref = href;
    const section = this.document.getSection(fromSpine);
    if (section?.resolveHref) {
      try {
        resolvedHref = section.resolveHref(href);
      } catch {}
    }
    const target = this.document.resolveHref(resolvedHref);
    if (!target) {
      this.#recordScrollBack();
      void this.#renderer?.goToHref(href, fromSpine);
      return;
    }

    try {
      const targetSec = this.document.getSection(target.spineIndex);
      const targetDoc = await targetSec?.createDocument();
      const anchorEl = targetDoc ? target.anchor(targetDoc) : null;
      let html = "";
      if (anchorEl && "outerHTML" in anchorEl) {
        const container =
          (anchorEl as Element).closest("aside, li, dd, p, div") ??
          (anchorEl as Element);
        html = container.innerHTML || container.textContent || "";
      }
      if (!html.trim()) {
        this.#recordScrollBack();
        void this.#renderer?.goToHref(href, fromSpine);
        return;
      }
      this.#footnotePopup.show(html, anchorRect, () => {
        this.#recordScrollBack();
        void this.#renderer?.goToHref(href, fromSpine);
      });
    } catch {
      this.#recordScrollBack();
      void this.#renderer?.goToHref(href, fromSpine);
    }
  }

  onDocumentChange(event: DocEventName): void {
    if (ANNOTATION_EVENTS.has(event)) {
      this.#renderer?.syncAnnotations();
    }
  }

  async setFlowMode(flow: EpubFlowMode): Promise<void> {
    if (this.document.isFixedLayout) return;
    const nextSpread = flowToSpreadMode(flow);
    if (nextSpread === this.spreadMode && this.#renderer) return;

    const before = this.captureEpubLocation();
    this.spreadMode = nextSpread;
    await this.#mountActiveRenderer();
    await this.restoreEpubLocation(before);
    this.#notifyLocationChanged();
  }

  captureEpubLocation(): EpubCapturedLocation {
    if (this.#renderer) {
      this.#currentLocation = this.#renderer.captureLocation();
    }
    return { ...this.#currentLocation };
  }

  async restoreEpubLocation(loc: EpubCapturedLocation): Promise<void> {
    if (!this.#renderer) return;
    if (loc.cfi) {
      try {
        await this.#renderer.goToCfi(loc.cfi);
        return;
      } catch {}
    }
    await this.#renderer.goToPosition(loc.spineIndex, loc.fraction);
  }

  getCurrentPage(): number {
    return this.document.locationMap.locationFor(
      this.#currentLocation.spineIndex,
      this.#currentLocation.fraction,
    );
  }

  getProgress(): number {
    return this.document.locationMap.progressFor(
      this.#currentLocation.spineIndex,
      this.#currentLocation.fraction,
    );
  }

  scrollToTop(): void {
    this.#renderer?.scrollToTop();
  }

  scrollToBottom(): void {
    this.#renderer?.scrollToBottom();
  }

  scrollToPage(pageNumber: number): void {
    const target = this.document.locationMap.positionForLocation(pageNumber);
    this.#recordScrollBack();
    void this.#renderer?.goToPosition(target.spineIndex, target.fraction);
  }

  scrollToRelative(delta: number): void {
    if (this.spreadMode !== 0 || this.document.isFixedLayout) {
      if (delta > 0) void this.nextPage();
      else if (delta < 0) void this.prevPage();
      return;
    }
    const nextLoc = Math.max(
      1,
      Math.min(this.document.numPages, this.getCurrentPage() + delta),
    );
    this.scrollToPage(nextLoc);
  }

  scrollBy(dx: number, dy: number): void {
    this.#renderer?.scrollBy(dx, dy);
  }

  async nextPage(): Promise<void> {
    if (this.#renderer?.nextPage) {
      await this.#renderer.nextPage();
    } else {
      this.scroller.scrollBy({
        top: Math.round(this.scroller.clientHeight * 0.85),
        behavior: "smooth",
      });
    }
  }

  async prevPage(): Promise<void> {
    if (this.#renderer?.prevPage) {
      await this.#renderer.prevPage();
    } else {
      this.scroller.scrollBy({
        top: -Math.round(this.scroller.clientHeight * 0.85),
        behavior: "smooth",
      });
    }
  }

  navigateToOutlineItem(item: ReaderOutlineItem): void {
    this.#recordScrollBack();
    if (item.href) {
      void this.#renderer?.goToHref(item.href);
      return;
    }
    if (typeof item.spineIndex === "number") {
      void this.#renderer?.goToPosition(item.spineIndex, 0);
      return;
    }
    this.scrollToPage(item.pageIndex + 1);
  }

  navigateToAnnotation(annotationId: string): void {
    const annot = this.document.getEpubAnnotation(annotationId);
    if (!annot) return;
    this.#recordScrollBack();
    void this.#renderer?.goToCfi(annot.cfi);
  }

  zoom(delta: number): void {
    if (this.document.isFixedLayout) {
      this.scale = Math.max(0.5, Math.min(2.5, this.scale + delta));
      this.#renderer?.setFixedScale?.(this.scale);
      this.controls.updateZoomDisplay();
      return;
    }
    const step = delta > 0 ? 2 : -2;
    const next = normalizeEpubTypography({
      ...this.#typography,
      fontSize: this.#typography.fontSize + step,
    });
    void Config.set("epub_typography", next);
  }

  fit(_mode?: number, _target?: number): number {
    if (this.document.isFixedLayout) {
      this.scale = 1;
      this.#renderer?.setFixedScale?.(1);
      this.controls.updateZoomDisplay();
      return 1;
    }
    const currentIdx = WIDTH_PRESETS.findIndex(
      (w) => Math.abs(w - this.#typography.pageWidth) <= 30,
    );
    const nextWidth = WIDTH_PRESETS[(currentIdx + 1) % WIDTH_PRESETS.length];
    const next = normalizeEpubTypography({
      ...this.#typography,
      pageWidth: nextWidth,
    });
    void Config.set("epub_typography", next);
    return nextWidth >= 850 ? 1 : 2;
  }

  spread(): SpreadMode {
    if (this.document.isFixedLayout) {
      const nextSpread: SpreadMode = this.spreadMode === 2 ? 1 : 2;
      this.spreadMode = nextSpread;
      const before = this.captureEpubLocation();
      void this.#mountActiveRenderer().then(() =>
        this.restoreEpubLocation(before),
      );
      return nextSpread;
    }
    const nextSpread = ((this.spreadMode + 1) % 3) as SpreadMode;
    const nextFlow = spreadModeToFlow(nextSpread);
    const nextTypo = normalizeEpubTypography({
      ...this.#typography,
      flow: nextFlow,
    });
    void Config.set("epub_typography", nextTypo);
    return nextSpread;
  }

  rotate(): void {}
  resetRotation(): void {}

  setHandMode(on: boolean): void {
    this.handMode = on;
  }

  refreshAllPages(): void {
    this.#renderer?.applyTheme(this.#typography, this.#isNightMode);
  }

  captureSplitSeed(): SplitPaneSeed {
    const loc = this.captureEpubLocation();
    return {
      kind: "epub",
      cfi: loc.cfi,
      spineIndex: loc.spineIndex,
      fraction: loc.fraction,
    };
  }

  applySplitSeed(seed: SplitPaneSeed): void {
    if (seed.kind !== "epub") return;
    void this.restoreEpubLocation({
      cfi: seed.cfi,
      spineIndex: seed.spineIndex,
      fraction: seed.fraction,
    });
  }

  setSearchHighlights(matches: EpubSearchMatch[], focusedId: string | null): void {
    this.#searchMatches = matches;
    this.#focusedMatchId = focusedId;
    this.#renderer?.setSearchMatches(matches, focusedId);
  }

  async focusSearchMatch(match: EpubSearchMatch): Promise<void> {
    this.#focusedMatchId = match.id;
    await this.#renderer?.focusSearchMatch(match);
  }

  clearSearchHighlights(): void {
    this.#searchMatches = [];
    this.#focusedMatchId = null;
    this.#renderer?.setSearchMatches([], null);
  }

  destroy(): void {
    this.#destroyed = true;
    this.document.unsubscribe(this);
    this.#unsubscribeConfig?.();
    this.#unsubscribeConfig = null;
    this.#nightModeObserver?.disconnect();
    this.#nightModeObserver = null;
    this.#renderer?.destroy();
    this.#renderer = null;
    this.#annotationController.destroy();
    this.#footnotePopup.destroy();
    this.controls.destroy();
    this.scrollBack.destroy();
    this.#onLocationListeners.clear();
  }
}
