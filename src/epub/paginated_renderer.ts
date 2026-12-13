import "foliate-js/paginator.js";
import "foliate-js/fixed-layout.js";
import { Overlayer } from "foliate-js/overlayer.js";
import { buildEpubThemeCss } from "./theme_css.js";
import { sanitizeChapterDocument } from "./sanitize.js";
import { attachIframeBridge } from "./iframe_bridge.js";
import { EPUB_ANNOTATION_COLOR_HEX } from "./annotation_store.js";
import { findTextRangeInDocument } from "./search.js";

import type { Paginator } from "foliate-js/paginator.js";
import type { FixedLayout } from "foliate-js/fixed-layout.js";
import type { EpubDocumentModel } from "./document.js";
import type { EpubTypography } from "../ui/settings/config.js";
import type { EpubSearchMatch } from "./search.js";
import type {
  EpubCapturedLocation,
  EpubFlowRenderer,
  EpubRendererHost,
} from "./continuous_renderer.js";

const ANNOT_PREFIX = "annot:";
const SEARCH_MATCH_PREFIX = "search:";

/**
 * Paginated (1-page & 2-page facing spread) and Fixed-Layout EPUB renderer
 * backed by `foliate-js`'s `<foliate-paginator>` and `<foliate-fxl>`.
 */
export class PaginatedEpubRenderer implements EpubFlowRenderer {
  #doc: EpubDocumentModel;
  #host: EpubRendererHost;
  #typography: EpubTypography;
  #isNightMode: boolean;
  #spreadCount: 1 | 2;
  #fixedScale = 1;

  #stage: HTMLDivElement | null = null;
  #card: HTMLDivElement | null = null;
  #rendererEl: Paginator | FixedLayout | null = null;
  #overlayers = new Map<number, { doc: Document; overlayer: Overlayer }>();
  #detachBridges = new Map<number, () => void>();
  #lastLocation: EpubCapturedLocation = { cfi: null, spineIndex: 0, fraction: 0 };
  #searchMatches: EpubSearchMatch[] = [];
  #focusedMatchId: string | null = null;
  #wheelCooldown = 0;
  #destroyed = false;

  constructor(
    doc: EpubDocumentModel,
    typography: EpubTypography,
    isNightMode: boolean,
    spreadCount: 1 | 2,
    host: EpubRendererHost,
  ) {
    this.#doc = doc;
    this.#typography = typography;
    this.#isNightMode = isNightMode;
    this.#spreadCount = spreadCount;
    this.#host = host;
  }

  async mount(container: HTMLElement, _scroller: HTMLElement): Promise<void> {
    this.#destroyed = false;

    const stage = document.createElement("div");
    stage.className = "epub-paginated-stage";

    const card = document.createElement("div");
    card.className = `epub-paginated-card ${
      this.#spreadCount === 2 ? "epub-paginated-spread" : "epub-paginated-single"
    }`;

    const prevZone = document.createElement("button");
    prevZone.type = "button";
    prevZone.className = "epub-page-turn-zone epub-page-turn-prev";
    prevZone.setAttribute("aria-label", "Previous page");
    prevZone.innerHTML = "<span>‹</span>";
    prevZone.addEventListener("click", () => void this.prevPage());

    const nextZone = document.createElement("button");
    nextZone.type = "button";
    nextZone.className = "epub-page-turn-zone epub-page-turn-next";
    nextZone.setAttribute("aria-label", "Next page");
    nextZone.innerHTML = "<span>›</span>";
    nextZone.addEventListener("click", () => void this.nextPage());

    const tagName = this.#doc.isFixedLayout ? "foliate-fxl" : "foliate-paginator";
    const rendererEl = document.createElement(tagName) as Paginator | FixedLayout;
    rendererEl.className = "epub-foliate-renderer";

    card.appendChild(rendererEl);
    stage.appendChild(prevZone);
    stage.appendChild(card);
    stage.appendChild(nextZone);
    container.replaceChildren(stage);

    this.#stage = stage;
    this.#card = card;
    this.#rendererEl = rendererEl;

    this.#applyLayoutAttributes();

    rendererEl.addEventListener("load", this.#onSectionLoad as EventListener);
    rendererEl.addEventListener(
      "create-overlayer",
      this.#onCreateOverlayer as EventListener,
    );
    rendererEl.addEventListener("relocate", this.#onRelocate as EventListener);
    stage.addEventListener("wheel", this.#onWheel, { passive: false });

    const book = this.#doc.getBook();
    if (book) {
      rendererEl.open(book);
      this.#pushStyles();
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#stage?.removeEventListener("wheel", this.#onWheel);
    for (const detach of this.#detachBridges.values()) {
      detach();
    }
    this.#detachBridges.clear();
    this.#overlayers.clear();
    if (this.#rendererEl) {
      this.#rendererEl.removeEventListener(
        "load",
        this.#onSectionLoad as EventListener,
      );
      this.#rendererEl.removeEventListener(
        "create-overlayer",
        this.#onCreateOverlayer as EventListener,
      );
      this.#rendererEl.removeEventListener(
        "relocate",
        this.#onRelocate as EventListener,
      );
      try {
        this.#rendererEl.destroy();
      } catch {}
      this.#rendererEl = null;
    }
    this.#stage?.remove();
    this.#stage = null;
    this.#card = null;
  }

  #applyLayoutAttributes(): void {
    const el = this.#rendererEl;
    if (!el) return;
    if (!this.#doc.isFixedLayout) {
      el.setAttribute("flow", "paginated");
      el.setAttribute("max-column-count", String(this.#spreadCount));
      const inlineMax =
        this.#spreadCount === 2
          ? Math.round(this.#typography.pageWidth * 0.85)
          : this.#typography.pageWidth;
      el.setAttribute("max-inline-size", `${inlineMax}px`);
      el.setAttribute("gap", this.#spreadCount === 2 ? "6%" : "4%");
      el.setAttribute("margin", `${this.#typography.margin}px`);
    }
    if (this.#card) {
      const cardMax =
        this.#spreadCount === 2
          ? Math.min(1440, this.#typography.pageWidth * 2 + 80)
          : this.#typography.pageWidth + this.#typography.margin * 2;
      this.#card.style.maxWidth = `${cardMax}px`;
      if (this.#doc.isFixedLayout) {
        this.#card.style.transform =
          this.#fixedScale !== 1 ? `scale(${this.#fixedScale})` : "";
      }
    }
  }

  #pushStyles(): void {
    if (this.#doc.isFixedLayout || !this.#rendererEl) return;
    const css = buildEpubThemeCss(this.#typography, this.#isNightMode);
    if ("setStyles" in this.#rendererEl && typeof this.#rendererEl.setStyles === "function") {
      this.#rendererEl.setStyles(css);
    }
  }

  #onSectionLoad = (event: CustomEvent<{ doc: Document; index: number }>) => {
    if (this.#destroyed) return;
    const { doc, index } = event.detail;
    if (!doc) return;

    sanitizeChapterDocument(doc);
    this.#detachBridges.get(index)?.();

    const frame = doc.defaultView?.frameElement as HTMLIFrameElement | null;
    if (frame) {
      const detach = attachIframeBridge(frame, index, {
        onSelect: (payload) => this.#host.onSelect(payload),
        onClearSelection: () => this.#host.onClearSelection(),
        onInternalLink: (href, idx) => this.#host.onInternalLink(href, idx),
        onFootnoteLink: (href, rect, idx) =>
          this.#host.onFootnoteLink(href, rect, idx),
        onFocusPane: () => this.#host.onFocusPane(),
        onHitTestClick: (pt, ev) => {
          const entry = this.#overlayers.get(index);
          if (!entry) return false;
          const [key] = entry.overlayer.hitTest(pt);
          if (typeof key === "string" && key.startsWith(ANNOT_PREFIX)) {
            this.#host.onAnnotationClick(key.slice(ANNOT_PREFIX.length), ev);
            return true;
          }
          return false;
        },
      });
      this.#detachBridges.set(index, detach);
    }
  };

  #onCreateOverlayer = (
    event: CustomEvent<{
      doc: Document;
      index: number;
      attach: (overlay: Overlayer) => void;
    }>,
  ) => {
    if (this.#destroyed) return;
    const { doc, index, attach } = event.detail;
    const overlayer = new Overlayer(doc);
    attach(overlayer);
    this.#overlayers.set(index, { doc, overlayer });
    this.#populateOverlayer(index, doc, overlayer);
  };

  #onRelocate = (
    event: CustomEvent<{
      index: number;
      fraction: number;
      range?: Range;
    }>,
  ) => {
    if (this.#destroyed) return;
    const { index, fraction, range } = event.detail;
    const safeIdx = Number.isInteger(index) ? index : 0;
    const safeFrac = Number.isFinite(fraction)
      ? Math.max(0, Math.min(1, fraction))
      : 0;
    let cfi: string | null = null;
    if (range) {
      try {
        cfi = this.#doc.getCfiFromRange(safeIdx, range);
      } catch {}
    }
    this.#lastLocation = { cfi, spineIndex: safeIdx, fraction: safeFrac };
    this.#host.onLocationChange(this.#lastLocation);
  };

  #onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) return;
    const delta =
      Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(delta) < 18) return;
    e.preventDefault();
    const now = Date.now();
    if (now - this.#wheelCooldown < 220) return;
    this.#wheelCooldown = now;
    if (delta > 0) void this.nextPage();
    else void this.prevPage();
  };

  #populateOverlayer(
    spineIndex: number,
    doc: Document,
    overlayer: Overlayer,
  ): void {
    const annots = this.#doc.getEpubAnnotationsForSection(spineIndex);
    for (const annot of annots) {
      const resolved = this.#doc.resolveCfi(annot.cfi);
      if (!resolved) continue;
      let target: Range | Element | null = null;
      try {
        target = resolved.anchor(doc);
      } catch {
        continue;
      }
      if (!target) continue;
      let range: Range;
      if (target instanceof Range || "startContainer" in target) {
        range = target as Range;
      } else {
        range = doc.createRange();
        range.selectNodeContents(target);
      }
      const hex = EPUB_ANNOTATION_COLOR_HEX[annot.color] ?? "#FFB300";
      const draw =
        annot.type === "underline" ? Overlayer.underline : Overlayer.highlight;
      try {
        overlayer.add(`${ANNOT_PREFIX}${annot.id}`, range, draw, {
          color: hex,
        });
      } catch {}
    }

    const chapterMatches = this.#searchMatches.filter(
      (m) => m.spineIndex === spineIndex,
    );
    for (const match of chapterMatches) {
      const range = findTextRangeInDocument(
        doc,
        match.query,
        match.matchIndexInSection,
      );
      if (!range) continue;
      const isFocused = match.id === this.#focusedMatchId;
      try {
        overlayer.add(
          `${SEARCH_MATCH_PREFIX}${match.id}`,
          range,
          Overlayer.highlight,
          { color: isFocused ? "#FF6D00" : "#FFD54F" },
        );
      } catch {}
    }
  }

  #clearAndRepopulateOverlayers(): void {
    for (const [idx, entry] of this.#overlayers) {
      // Remove all existing SVG children cleanly via remove/re-add.
      while (entry.overlayer.element.firstChild) {
        entry.overlayer.element.firstChild.remove();
      }
      // Also clear Overlayer's internal map by removing known keys if present,
      // or replacing overlayer via recreate: since foliate-paginator holds the
      // SVG reference, clearing known keys safely resets it.
      for (const annot of this.#doc.getAllEpubAnnotations()) {
        entry.overlayer.remove(`${ANNOT_PREFIX}${annot.id}`);
      }
      for (const match of this.#searchMatches) {
        entry.overlayer.remove(`${SEARCH_MATCH_PREFIX}${match.id}`);
      }
      this.#populateOverlayer(idx, entry.doc, entry.overlayer);
    }
  }

  async goToCfi(cfi: string): Promise<void> {
    const resolved = this.#doc.resolveCfi(cfi);
    if (!resolved || !this.#rendererEl) return;
    await this.#rendererEl.goTo({
      index: resolved.spineIndex,
      anchor: resolved.anchor,
    });
  }

  async goToPosition(spineIndex: number, fraction: number): Promise<void> {
    if (!this.#rendererEl || this.#doc.spineCount === 0) return;
    const idx = Math.max(0, Math.min(this.#doc.spineCount - 1, spineIndex));
    await this.#rendererEl.goTo({
      index: idx,
      anchor: Math.max(0, Math.min(1, fraction)),
    });
  }

  async goToHref(href: string, fromSpineIndex?: number): Promise<void> {
    if (!this.#rendererEl) return;
    let resolvedHref = href;
    if (fromSpineIndex !== undefined) {
      const sec = this.#doc.getSection(fromSpineIndex);
      if (sec?.resolveHref) {
        try {
          resolvedHref = sec.resolveHref(href);
        } catch {}
      }
    }
    const resolved = this.#doc.resolveHref(resolvedHref);
    if (!resolved) return;
    await this.#rendererEl.goTo({
      index: resolved.spineIndex,
      anchor: resolved.anchor,
    });
  }

  async focusSearchMatch(match: EpubSearchMatch): Promise<void> {
    if (!this.#rendererEl) return;
    await this.#rendererEl.goTo({
      index: match.spineIndex,
      anchor: (doc: Document) =>
        findTextRangeInDocument(doc, match.query, match.matchIndexInSection),
    });
    this.#clearAndRepopulateOverlayers();
  }

  captureLocation(): EpubCapturedLocation {
    return { ...this.#lastLocation };
  }

  applyTheme(typography: EpubTypography, isNightMode: boolean): void {
    this.#typography = typography;
    this.#isNightMode = isNightMode;
    this.#applyLayoutAttributes();
    this.#pushStyles();
    for (const entry of this.#overlayers.values()) {
      entry.overlayer.redraw();
    }
  }

  syncAnnotations(): void {
    this.#clearAndRepopulateOverlayers();
  }

  setSearchMatches(matches: EpubSearchMatch[], focusedId: string | null): void {
    const prev = this.#searchMatches;
    this.#searchMatches = matches;
    this.#focusedMatchId = focusedId;
    for (const [idx, entry] of this.#overlayers) {
      for (const m of prev) {
        entry.overlayer.remove(`${SEARCH_MATCH_PREFIX}${m.id}`);
      }
      this.#populateOverlayer(idx, entry.doc, entry.overlayer);
    }
  }

  scrollBy(dx: number, dy: number): void {
    const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    if (delta > 0) void this.nextPage();
    else if (delta < 0) void this.prevPage();
  }

  scrollToTop(): void {
    void this.goToPosition(0, 0);
  }

  scrollToBottom(): void {
    const last = Math.max(0, this.#doc.spineCount - 1);
    void this.goToPosition(last, 1);
  }

  async nextPage(): Promise<void> {
    await this.#rendererEl?.next();
  }

  async prevPage(): Promise<void> {
    await this.#rendererEl?.prev();
  }

  setFixedScale(scale: number): void {
    this.#fixedScale = Math.max(0.5, Math.min(2.5, scale));
    this.#applyLayoutAttributes();
  }
}
