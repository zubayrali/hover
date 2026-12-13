import { Overlayer } from "foliate-js/overlayer.js";
import { buildEpubThemeCss } from "./theme_css.js";
import { sanitizeChapterDocument } from "./sanitize.js";
import { attachIframeBridge } from "./iframe_bridge.js";
import { EPUB_ANNOTATION_COLOR_HEX } from "./annotation_store.js";
import { findTextRangeInDocument } from "./search.js";

import type { EpubDocumentModel } from "./document.js";
import type { EpubTypography } from "../ui/settings/config.js";
import type { EpubSearchMatch } from "./search.js";
import type { IframeSelectionPayload } from "./iframe_bridge.js";

export interface EpubCapturedLocation {
  cfi: string | null;
  spineIndex: number;
  fraction: number;
}

export interface EpubRendererHost {
  onLocationChange: (loc: EpubCapturedLocation) => void;
  onSelect: (payload: IframeSelectionPayload) => void;
  onClearSelection: () => void;
  onInternalLink: (href: string, spineIndex: number) => void;
  onFootnoteLink: (href: string, anchorRect: DOMRect, spineIndex: number) => void;
  onAnnotationClick: (annotationId: string, clientEvent: MouseEvent) => void;
  onFocusPane: () => void;
}

export interface EpubFlowRenderer {
  mount(container: HTMLElement, scroller: HTMLElement): Promise<void>;
  destroy(): void;
  goToCfi(cfi: string): Promise<void>;
  goToPosition(spineIndex: number, fraction: number): Promise<void>;
  goToHref(href: string, fromSpineIndex?: number): Promise<void>;
  focusSearchMatch(match: EpubSearchMatch): Promise<void>;
  captureLocation(): EpubCapturedLocation;
  applyTheme(typography: EpubTypography, isNightMode: boolean): void;
  syncAnnotations(): void;
  setSearchMatches(matches: EpubSearchMatch[], focusedId: string | null): void;
  scrollBy(dx: number, dy: number): void;
  scrollToTop(): void;
  scrollToBottom(): void;
  nextPage?(): Promise<void>;
  prevPage?(): Promise<void>;
  setFixedScale?(scale: number): void;
}

/**
 * Compute how many pixels `scroller.scrollTop` must shift when a chapter card
 * resizes, so chapters loading or reflowing above the viewport focus never
 * yank the reader's visible text.
 */
export function computeScrollCompensation(
  chapterBottomBefore: number,
  viewportFocusY: number,
  heightDelta: number,
): number {
  if (heightDelta === 0) return 0;
  if (chapterBottomBefore < viewportFocusY) {
    return heightDelta;
  }
  return 0;
}

/**
 * Fallback anchor when a chapter has no selectable text node (e.g. a cover
 * image page) or hasn't finished mounting yet.
 */
export function computeVisibleAnchorFallback(
  spineIndex: number,
  scrollTop: number,
  cardTop: number,
  cardHeight: number,
): { spineIndex: number; fraction: number } {
  if (!Number.isFinite(cardHeight) || cardHeight <= 0) {
    return { spineIndex, fraction: 0 };
  }
  const raw = (scrollTop - cardTop) / cardHeight;
  const fraction = Math.max(0, Math.min(1, Number.isFinite(raw) ? raw : 0));
  return { spineIndex, fraction };
}

interface MountedChapter {
  spineIndex: number;
  cardEl: HTMLDivElement;
  frameWrap: HTMLDivElement;
  iframe: HTMLIFrameElement;
  doc: Document | null;
  overlayer: Overlayer | null;
  resizeObserver: ResizeObserver | null;
  detachBridge: (() => void) | null;
  measuredHeight: number;
  loadPromise: Promise<Document | null>;
}

const MOUNT_BUFFER_CHAPTERS = 2;
const SEARCH_MATCH_PREFIX = "search:";
const ANNOT_PREFIX = "annot:";

/**
 * Hover-native whole-book continuous vertical scroll renderer for EPUBs.
 *
 * Renders spine chapters as centered floating paper cards inside Hover's
 * `.pane-scroll-area`, lazily mounting chapters near the viewport and
 * compensating scrollTop whenever an above-viewport chapter resizes.
 */
export class ContinuousEpubRenderer implements EpubFlowRenderer {
  #doc: EpubDocumentModel;
  #host: EpubRendererHost;
  #typography: EpubTypography;
  #isNightMode: boolean;

  #container: HTMLElement | null = null;
  #scroller: HTMLElement | null = null;
  #stage: HTMLDivElement | null = null;
  #cards: HTMLDivElement[] = [];
  #cardHeights: number[] = [];
  #mounted = new Map<number, MountedChapter>();
  #visibleIndices = new Set<number>();
  #observer: IntersectionObserver | null = null;
  #scrollRaf: number | null = null;
  #suppressCompensation = false;
  #destroyed = false;

  #searchMatches: EpubSearchMatch[] = [];
  #focusedMatchId: string | null = null;
  #lastLocation: EpubCapturedLocation = { cfi: null, spineIndex: 0, fraction: 0 };

  constructor(
    doc: EpubDocumentModel,
    typography: EpubTypography,
    isNightMode: boolean,
    host: EpubRendererHost,
  ) {
    this.#doc = doc;
    this.#typography = typography;
    this.#isNightMode = isNightMode;
    this.#host = host;
  }

  async mount(container: HTMLElement, scroller: HTMLElement): Promise<void> {
    this.#container = container;
    this.#scroller = scroller;
    this.#destroyed = false;

    const stage = document.createElement("div");
    stage.className = "epub-continuous-stage";
    this.#stage = stage;
    this.#applyStageLayoutVars();

    const count = this.#doc.spineCount;
    this.#cards = [];
    this.#cardHeights = [];

    for (let i = 0; i < count; i++) {
      const weight = this.#doc.locationMap.weightFor(i);
      const estimated = Math.max(420, Math.min(4800, weight * 850));
      const card = document.createElement("div");
      card.className = "epub-chapter-card";
      card.dataset.spineIndex = String(i);
      card.style.minHeight = `${estimated}px`;
      stage.appendChild(card);
      this.#cards.push(card);
      this.#cardHeights.push(estimated);
    }

    container.replaceChildren(stage);

    this.#observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const idx = Number((entry.target as HTMLElement).dataset.spineIndex);
          if (!Number.isInteger(idx)) continue;
          if (entry.isIntersecting) {
            this.#visibleIndices.add(idx);
          } else {
            this.#visibleIndices.delete(idx);
          }
        }
        this.#reconcileMountedChapters();
      },
      {
        root: scroller,
        rootMargin: "1500px 0px",
        threshold: 0,
      },
    );

    for (const card of this.#cards) {
      this.#observer.observe(card);
    }

    scroller.addEventListener("scroll", this.#onScroll, { passive: true });

    // Mount the opening chapter immediately so first paint isn't empty.
    if (count > 0) {
      await this.#ensureChapterMounted(0);
      if (count > 1) void this.#ensureChapterMounted(1);
    }
    this.#emitLocation();
  }

  destroy(): void {
    this.#destroyed = true;
    if (this.#scrollRaf !== null) {
      cancelAnimationFrame(this.#scrollRaf);
      this.#scrollRaf = null;
    }
    this.#scroller?.removeEventListener("scroll", this.#onScroll);
    this.#observer?.disconnect();
    this.#observer = null;
    for (const idx of Array.from(this.#mounted.keys())) {
      this.#unmountChapter(idx);
    }
    this.#mounted.clear();
    this.#visibleIndices.clear();
    this.#cards = [];
    this.#cardHeights = [];
    this.#stage?.remove();
    this.#stage = null;
  }

  #applyStageLayoutVars(): void {
    if (!this.#stage) return;
    this.#stage.style.setProperty(
      "--epub-page-width",
      `${this.#typography.pageWidth}px`,
    );
    this.#stage.style.setProperty(
      "--epub-margin",
      `${this.#typography.margin}px`,
    );
  }

  #reconcileMountedChapters(): void {
    if (this.#destroyed || this.#cards.length === 0) return;
    const wanted = new Set<number>();
    if (this.#visibleIndices.size === 0) {
      const active = this.#findFocusedSpineIndex();
      for (
        let i = Math.max(0, active - MOUNT_BUFFER_CHAPTERS);
        i <= Math.min(this.#cards.length - 1, active + MOUNT_BUFFER_CHAPTERS);
        i++
      ) {
        wanted.add(i);
      }
    } else {
      for (const idx of this.#visibleIndices) {
        for (
          let i = Math.max(0, idx - MOUNT_BUFFER_CHAPTERS);
          i <= Math.min(this.#cards.length - 1, idx + MOUNT_BUFFER_CHAPTERS);
          i++
        ) {
          wanted.add(i);
        }
      }
    }

    for (const idx of wanted) {
      if (!this.#mounted.has(idx)) {
        void this.#ensureChapterMounted(idx);
      }
    }
    for (const idx of Array.from(this.#mounted.keys())) {
      if (!wanted.has(idx)) {
        this.#unmountChapter(idx);
      }
    }
  }

  async #ensureChapterMounted(spineIndex: number): Promise<Document | null> {
    if (this.#destroyed) return null;
    const existing = this.#mounted.get(spineIndex);
    if (existing) return existing.loadPromise;

    const cardEl = this.#cards[spineIndex];
    if (!cardEl) return null;

    const frameWrap = document.createElement("div");
    frameWrap.className = "epub-chapter-frame-wrap";

    const iframe = document.createElement("iframe");
    iframe.className = "epub-chapter-iframe";
    iframe.setAttribute("scrolling", "no");
    iframe.setAttribute("title", `Chapter ${spineIndex + 1}`);
    iframe.style.height = `${this.#cardHeights[spineIndex]}px`;

    frameWrap.appendChild(iframe);
    cardEl.replaceChildren(frameWrap);

    let resolveLoad!: (doc: Document | null) => void;
    const loadPromise = new Promise<Document | null>((resolve) => {
      resolveLoad = resolve;
    });

    const record: MountedChapter = {
      spineIndex,
      cardEl,
      frameWrap,
      iframe,
      doc: null,
      overlayer: null,
      resizeObserver: null,
      detachBridge: null,
      measuredHeight: this.#cardHeights[spineIndex],
      loadPromise,
    };
    this.#mounted.set(spineIndex, record);

    try {
      const url = await this.#doc.loadSectionUrl(spineIndex);
      if (this.#destroyed || this.#mounted.get(spineIndex) !== record) {
        resolveLoad(null);
        return null;
      }

      iframe.addEventListener(
        "load",
        () => {
          if (this.#destroyed || this.#mounted.get(spineIndex) !== record) {
            resolveLoad(null);
            return;
          }
          const doc = iframe.contentDocument;
          if (!doc) {
            resolveLoad(null);
            return;
          }
          record.doc = doc;
          sanitizeChapterDocument(doc);
          this.#injectChapterStyle(doc);

          const overlayer = new Overlayer(doc);
          overlayer.element.classList.add("epub-overlayer-svg");
          frameWrap.appendChild(overlayer.element);
          record.overlayer = overlayer;

          record.detachBridge = attachIframeBridge(iframe, spineIndex, {
            onSelect: (payload) => this.#host.onSelect(payload),
            onClearSelection: () => this.#host.onClearSelection(),
            onInternalLink: (href, idx) => this.#host.onInternalLink(href, idx),
            onFootnoteLink: (href, rect, idx) =>
              this.#host.onFootnoteLink(href, rect, idx),
            onFocusPane: () => this.#host.onFocusPane(),
            onHitTestClick: (pt, ev) => {
              const [key] = overlayer.hitTest(pt);
              if (typeof key === "string" && key.startsWith(ANNOT_PREFIX)) {
                const annotId = key.slice(ANNOT_PREFIX.length);
                this.#host.onAnnotationClick(annotId, ev);
                return true;
              }
              return false;
            },
          });

          const measureAndResize = () => {
            if (this.#destroyed || !record.doc) return;
            const bodyHeight = record.doc.body?.scrollHeight ?? 0;
            const docHeight = record.doc.documentElement?.scrollHeight ?? 0;
            const nextHeight = Math.max(120, bodyHeight, docHeight);
            this.#applyMeasuredCardHeight(record, nextHeight);
            record.overlayer?.redraw();
          };

          measureAndResize();
          // Re-measure once images/fonts settle.
          requestAnimationFrame(measureAndResize);

          if (typeof ResizeObserver !== "undefined" && doc.documentElement) {
            const ro = new ResizeObserver(() => measureAndResize());
            ro.observe(doc.documentElement);
            if (doc.body) ro.observe(doc.body);
            record.resizeObserver = ro;
          }

          this.#renderChapterAnnotations(record);
          this.#renderChapterSearchMatches(record);
          resolveLoad(doc);
        },
        { once: true },
      );

      iframe.src = url;
    } catch (err) {
      console.warn(`[EpubContinuous] Failed to load chapter ${spineIndex}:`, err);
      resolveLoad(null);
    }

    return loadPromise;
  }

  #unmountChapter(spineIndex: number): void {
    const record = this.#mounted.get(spineIndex);
    if (!record) return;
    record.resizeObserver?.disconnect();
    record.detachBridge?.();
    record.cardEl.style.minHeight = `${record.measuredHeight}px`;
    record.cardEl.replaceChildren();
    this.#mounted.delete(spineIndex);
  }

  #applyMeasuredCardHeight(record: MountedChapter, nextHeight: number): void {
    const oldHeight = record.measuredHeight;
    const delta = nextHeight - oldHeight;
    if (Math.abs(delta) < 1) return;

    const scroller = this.#scroller;
    const cardBottomBefore = record.cardEl.offsetTop + record.cardEl.offsetHeight;
    const focusY = scroller ? scroller.scrollTop + scroller.clientHeight * 0.35 : 0;

    record.measuredHeight = nextHeight;
    this.#cardHeights[record.spineIndex] = nextHeight;
    record.iframe.style.height = `${nextHeight}px`;
    record.cardEl.style.minHeight = `${nextHeight}px`;

    if (scroller && !this.#suppressCompensation) {
      const compensation = computeScrollCompensation(
        cardBottomBefore,
        focusY,
        delta,
      );
      if (compensation !== 0) {
        scroller.scrollTop += compensation;
      }
    }
  }

  #injectChapterStyle(doc: Document): void {
    const css =
      buildEpubThemeCss(this.#typography, this.#isNightMode) +
      "\nhtml, body { margin: 0 !important; padding: 0 !important; overflow: hidden !important; height: auto !important; }";
    let style = doc.getElementById("hover-epub-theme") as HTMLStyleElement | null;
    if (!style) {
      style = doc.createElement("style");
      style.id = "hover-epub-theme";
      (doc.head ?? doc.documentElement).appendChild(style);
    }
    style.textContent = css;
  }

  #renderChapterAnnotations(record: MountedChapter): void {
    if (!record.doc || !record.overlayer) return;
    const annots = this.#doc.getEpubAnnotationsForSection(record.spineIndex);
    // Clear previous annotation keys by rebuilding cleanly: remove stale keys
    // is handled because Overlayer.add overwrites existing keys; for deletes
    // we recreate the overlayer on syncAnnotations().
    for (const annot of annots) {
      const resolved = this.#doc.resolveCfi(annot.cfi);
      if (!resolved) continue;
      let target: Range | Element | null = null;
      try {
        target = resolved.anchor(record.doc);
      } catch {
        continue;
      }
      if (!target) continue;
      let range: Range;
      if (target instanceof Range || "startContainer" in target) {
        range = target as Range;
      } else {
        range = record.doc.createRange();
        range.selectNodeContents(target);
      }
      const hex = EPUB_ANNOTATION_COLOR_HEX[annot.color] ?? "#FFB300";
      const draw =
        annot.type === "underline" ? Overlayer.underline : Overlayer.highlight;
      try {
        record.overlayer.add(`${ANNOT_PREFIX}${annot.id}`, range, draw, {
          color: hex,
        });
      } catch {}
    }
  }

  #renderChapterSearchMatches(record: MountedChapter): void {
    if (!record.doc || !record.overlayer) return;
    const chapterMatches = this.#searchMatches.filter(
      (m) => m.spineIndex === record.spineIndex,
    );
    for (const match of chapterMatches) {
      const range = findTextRangeInDocument(
        record.doc,
        match.query,
        match.matchIndexInSection,
      );
      if (!range) continue;
      const isFocused = match.id === this.#focusedMatchId;
      try {
        record.overlayer.add(
          `${SEARCH_MATCH_PREFIX}${match.id}`,
          range,
          Overlayer.highlight,
          { color: isFocused ? "#FF6D00" : "#FFD54F" },
        );
      } catch {}
    }
  }

  #rebuildOverlayer(record: MountedChapter): void {
    if (!record.doc) return;
    record.overlayer?.element.remove();
    const overlayer = new Overlayer(record.doc);
    overlayer.element.classList.add("epub-overlayer-svg");
    record.frameWrap.appendChild(overlayer.element);
    record.overlayer = overlayer;
    this.#renderChapterAnnotations(record);
    this.#renderChapterSearchMatches(record);
  }

  #findFocusedSpineIndex(): number {
    const scroller = this.#scroller;
    if (!scroller || this.#cards.length === 0) return 0;
    const focusY = scroller.scrollTop + Math.min(180, scroller.clientHeight * 0.3);
    for (let i = 0; i < this.#cards.length; i++) {
      const card = this.#cards[i];
      if (card.offsetTop + card.offsetHeight >= focusY) {
        return i;
      }
    }
    return this.#cards.length - 1;
  }

  #findFirstVisibleRange(record: MountedChapter): Range | null {
    const doc = record.doc;
    const scroller = this.#scroller;
    if (!doc?.body || !scroller) return null;

    const frameRect = record.iframe.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const targetTopInIframe = Math.max(0, scrollerRect.top - frameRect.top + 12);

    const showText =
      typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
    const walker = doc.createTreeWalker(doc.body, showText);
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      const range = doc.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom >= targetTopInIframe) {
        const collapsed = doc.createRange();
        collapsed.setStart(node, 0);
        collapsed.setEnd(node, Math.min(1, node.nodeValue.length));
        return collapsed;
      }
    }
    return null;
  }

  captureLocation(): EpubCapturedLocation {
    const scroller = this.#scroller;
    if (!scroller || this.#cards.length === 0) {
      return this.#lastLocation;
    }
    const spineIndex = this.#findFocusedSpineIndex();
    const card = this.#cards[spineIndex];
    const fallback = computeVisibleAnchorFallback(
      spineIndex,
      scroller.scrollTop,
      card.offsetTop,
      card.offsetHeight,
    );

    const record = this.#mounted.get(spineIndex);
    let cfi: string | null = null;
    if (record?.doc) {
      const range = this.#findFirstVisibleRange(record);
      if (range) {
        cfi = this.#doc.getCfiFromRange(spineIndex, range);
      }
    }

    const loc: EpubCapturedLocation = {
      cfi,
      spineIndex: fallback.spineIndex,
      fraction: fallback.fraction,
    };
    this.#lastLocation = loc;
    return loc;
  }

  #onScroll = () => {
    if (this.#scrollRaf !== null) return;
    this.#scrollRaf = requestAnimationFrame(() => {
      this.#scrollRaf = null;
      if (this.#destroyed) return;
      this.#emitLocation();
    });
  };

  #emitLocation(): void {
    const scroller = this.#scroller;
    if (!scroller || this.#cards.length === 0) return;
    const spineIndex = this.#findFocusedSpineIndex();
    const card = this.#cards[spineIndex];
    const fallback = computeVisibleAnchorFallback(
      spineIndex,
      scroller.scrollTop,
      card.offsetTop,
      card.offsetHeight,
    );
    const loc: EpubCapturedLocation = {
      cfi: this.#lastLocation.spineIndex === spineIndex ? this.#lastLocation.cfi : null,
      spineIndex: fallback.spineIndex,
      fraction: fallback.fraction,
    };
    this.#lastLocation = loc;
    this.#host.onLocationChange(loc);
  }

  async #scrollTargetIntoView(
    spineIndex: number,
    target: Range | Element | null,
    fallbackFraction = 0,
  ): Promise<void> {
    const scroller = this.#scroller;
    const card = this.#cards[spineIndex];
    if (!scroller || !card) return;

    this.#suppressCompensation = true;
    try {
      const record = this.#mounted.get(spineIndex);
      if (target && record?.iframe) {
        const rect = target.getBoundingClientRect();
        const iframeTop = card.offsetTop + record.iframe.offsetTop;
        const targetTop = Math.max(0, iframeTop + rect.top - 32);
        scroller.scrollTo({ top: targetTop, behavior: "instant" });
      } else {
        const targetTop = Math.max(
          0,
          card.offsetTop + card.offsetHeight * Math.max(0, Math.min(1, fallbackFraction)),
        );
        scroller.scrollTo({ top: targetTop, behavior: "instant" });
      }
    } finally {
      requestAnimationFrame(() => {
        this.#suppressCompensation = false;
        this.#emitLocation();
      });
    }
  }

  async goToCfi(cfi: string): Promise<void> {
    const resolved = this.#doc.resolveCfi(cfi);
    if (!resolved) return;
    const idx = Math.max(
      0,
      Math.min(this.#cards.length - 1, resolved.spineIndex),
    );
    const card = this.#cards[idx];
    if (card && this.#scroller) {
      this.#scroller.scrollTop = card.offsetTop;
    }
    const doc = await this.#ensureChapterMounted(idx);
    let target: Range | Element | null = null;
    if (doc) {
      try {
        target = resolved.anchor(doc);
      } catch {}
    }
    await this.#scrollTargetIntoView(idx, target, 0);
  }

  async goToPosition(spineIndex: number, fraction: number): Promise<void> {
    if (this.#cards.length === 0) return;
    const idx = Math.max(0, Math.min(this.#cards.length - 1, spineIndex));
    await this.#ensureChapterMounted(idx);
    await this.#scrollTargetIntoView(idx, null, fraction);
  }

  async goToHref(href: string, fromSpineIndex?: number): Promise<void> {
    let resolvedHref = href;
    if (fromSpineIndex !== undefined) {
      const section = this.#doc.getSection(fromSpineIndex);
      if (section?.resolveHref) {
        try {
          resolvedHref = section.resolveHref(href);
        } catch {}
      }
    }
    const resolved = this.#doc.resolveHref(resolvedHref);
    if (!resolved) return;
    const idx = Math.max(
      0,
      Math.min(this.#cards.length - 1, resolved.spineIndex),
    );
    const card = this.#cards[idx];
    if (card && this.#scroller) {
      this.#scroller.scrollTop = card.offsetTop;
    }
    const doc = await this.#ensureChapterMounted(idx);
    let target: Range | Element | null = null;
    if (doc) {
      try {
        target = resolved.anchor(doc);
      } catch {}
    }
    await this.#scrollTargetIntoView(idx, target, 0);
  }

  async focusSearchMatch(match: EpubSearchMatch): Promise<void> {
    const doc = await this.#ensureChapterMounted(match.spineIndex);
    const record = this.#mounted.get(match.spineIndex);
    if (record) this.#rebuildOverlayer(record);
    const range = doc
      ? findTextRangeInDocument(doc, match.query, match.matchIndexInSection)
      : null;
    await this.#scrollTargetIntoView(match.spineIndex, range, 0);
  }

  applyTheme(typography: EpubTypography, isNightMode: boolean): void {
    const before = this.captureLocation();
    this.#typography = typography;
    this.#isNightMode = isNightMode;
    this.#applyStageLayoutVars();

    this.#suppressCompensation = true;
    for (const record of this.#mounted.values()) {
      if (!record.doc) continue;
      this.#injectChapterStyle(record.doc);
      const nextHeight = Math.max(
        120,
        record.doc.body?.scrollHeight ?? 0,
        record.doc.documentElement?.scrollHeight ?? 0,
      );
      record.measuredHeight = nextHeight;
      this.#cardHeights[record.spineIndex] = nextHeight;
      record.iframe.style.height = `${nextHeight}px`;
      record.cardEl.style.minHeight = `${nextHeight}px`;
      record.overlayer?.redraw();
    }

    requestAnimationFrame(() => {
      if (this.#destroyed) return;
      if (before.cfi) {
        void this.goToCfi(before.cfi);
      } else {
        void this.goToPosition(before.spineIndex, before.fraction);
      }
    });
  }

  syncAnnotations(): void {
    for (const record of this.#mounted.values()) {
      this.#rebuildOverlayer(record);
    }
  }

  setSearchMatches(matches: EpubSearchMatch[], focusedId: string | null): void {
    this.#searchMatches = matches;
    this.#focusedMatchId = focusedId;
    for (const record of this.#mounted.values()) {
      this.#rebuildOverlayer(record);
    }
  }

  scrollBy(dx: number, dy: number): void {
    this.#scroller?.scrollBy({ left: dx, top: dy, behavior: "auto" });
  }

  scrollToTop(): void {
    this.#scroller?.scrollTo({ top: 0, behavior: "smooth" });
  }

  scrollToBottom(): void {
    if (!this.#scroller) return;
    this.#scroller.scrollTo({
      top: this.#scroller.scrollHeight,
      behavior: "smooth",
    });
  }
}
