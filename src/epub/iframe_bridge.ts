/**
 * Event bridge attached to every mounted EPUB chapter iframe Document.
 *
 * Keeps Hover's global keyboard/VIM shortcuts responsive even after clicking
 * inside an iframe, converts iframe text-selection rects into host viewport
 * coordinates for `AnnotationToolbar`, and routes link clicks to internal
 * navigation, inline footnote previews, or external new tabs.
 */

export interface IframeSelectionPayload {
  spineIndex: number;
  doc: Document;
  range: Range;
  text: string;
  rect: DOMRect;
}

export interface IframeBridgeCallbacks {
  onSelect: (payload: IframeSelectionPayload) => void;
  onClearSelection: () => void;
  onInternalLink: (href: string, spineIndex: number) => void;
  onFootnoteLink: (href: string, anchorRect: DOMRect, spineIndex: number) => void;
  onHitTestClick?: (point: { x: number; y: number }, clientEvent: MouseEvent) => boolean;
  onFocusPane?: () => void;
}

const EPUB_OPS_NS = "http://www.idpf.org/2007/ops";
const FOOTNOTE_TYPES = new Set(["noteref", "biblioref", "glossref"]);
const FOOTNOTE_ROLES = new Set([
  "doc-noteref",
  "doc-biblioref",
  "doc-glossref",
]);

export function isFootnoteLink(anchor: HTMLAnchorElement | null): boolean {
  if (!anchor) return false;
  const epubType = (
    anchor.getAttributeNS?.(EPUB_OPS_NS, "type") ??
    anchor.getAttribute("epub:type") ??
    ""
  )
    .toLowerCase()
    .split(/\s+/);
  if (epubType.some((t) => FOOTNOTE_TYPES.has(t))) return true;

  const role = (anchor.getAttribute("role") ?? "").toLowerCase().split(/\s+/);
  if (role.some((r) => FOOTNOTE_ROLES.has(r))) return true;

  const cls = (anchor.getAttribute("class") ?? "").toLowerCase();
  if (/\b(?:footnote|endnote|noteref)[\w-]*\b/.test(cls)) return true;

  return false;
}

function isExternalHref(href: string): boolean {
  return /^(?:https?:|mailto:|tel:)/i.test(href.trim());
}

/**
 * Translate a DOMRect in iframe viewport coordinates into host window
 * viewport coordinates.
 */
export function iframeRectToHostRect(
  iframe: HTMLIFrameElement,
  rect: DOMRect,
): DOMRect {
  const frameBox = iframe.getBoundingClientRect();
  return new DOMRect(
    frameBox.left + rect.left,
    frameBox.top + rect.top,
    rect.width,
    rect.height,
  );
}

export function attachIframeBridge(
  iframe: HTMLIFrameElement,
  spineIndex: number,
  callbacks: IframeBridgeCallbacks,
): () => void {
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) return () => {};

  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    ) {
      return;
    }
    const synthetic = new KeyboardEvent("keydown", {
      key: e.key,
      code: e.code,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      bubbles: true,
      cancelable: true,
    });
    const notCanceled = document.dispatchEvent(synthetic);
    if (!notCanceled) {
      e.preventDefault();
    }
  };

  const onMouseDown = () => {
    callbacks.onFocusPane?.();
  };

  const onMouseUp = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const sel = win.getSelection();
    const text = sel?.toString().trim() ?? "";
    if (!sel || sel.isCollapsed || !text || sel.rangeCount === 0) {
      // Check if user clicked an existing highlight in the overlayer.
      if (callbacks.onHitTestClick) {
        const hit = callbacks.onHitTestClick({ x: e.clientX, y: e.clientY }, e);
        if (hit) return;
      }
      callbacks.onClearSelection();
      return;
    }

    const range = sel.getRangeAt(0).cloneRange();
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    callbacks.onSelect({
      spineIndex,
      doc,
      range,
      text,
      rect: iframeRectToHostRect(iframe, rect),
    });
  };

  const onClick = (e: MouseEvent) => {
    const target = e.target as Element | null;
    const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor) return;

    const rawHref = anchor.getAttribute("href")?.trim();
    if (!rawHref) return;

    e.preventDefault();
    if (/^\s*javascript:/i.test(rawHref)) return;

    if (isExternalHref(rawHref)) {
      window.open(rawHref, "_blank", "noopener,noreferrer");
      return;
    }

    if (isFootnoteLink(anchor)) {
      const anchorRect = iframeRectToHostRect(
        iframe,
        anchor.getBoundingClientRect(),
      );
      callbacks.onFootnoteLink(rawHref, anchorRect, spineIndex);
      return;
    }

    callbacks.onInternalLink(rawHref, spineIndex);
  };

  doc.addEventListener("keydown", onKeyDown);
  doc.addEventListener("mousedown", onMouseDown);
  doc.addEventListener("mouseup", onMouseUp);
  doc.addEventListener("click", onClick);

  return () => {
    doc.removeEventListener("keydown", onKeyDown);
    doc.removeEventListener("mousedown", onMouseDown);
    doc.removeEventListener("mouseup", onMouseUp);
    doc.removeEventListener("click", onClick);
  };
}
