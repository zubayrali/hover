import { sanitizeChapterMarkup } from "../../epub/sanitize.js";

/**
 * Lightweight inline preview popover for EPUB 3 footnotes (`noteref`),
 * echoing Hover's signature inline citation preview.
 */
export class FootnotePopup {
  #el: HTMLDivElement | null = null;
  #onOutsideClick: ((e: MouseEvent) => void) | null = null;
  #onEscape: ((e: KeyboardEvent) => void) | null = null;

  show(
    htmlContent: string,
    anchorRect: DOMRect,
    onGoToNote?: () => void,
  ): void {
    this.hide();

    const popup = document.createElement("div");
    popup.className = "epub-footnote-popup";
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "Footnote preview");

    const safeHtml = sanitizeChapterMarkup(htmlContent);
    popup.innerHTML = `
      <div class="epub-footnote-body">${safeHtml}</div>
      <div class="epub-footnote-footer">
        ${onGoToNote ? '<button type="button" class="epub-footnote-jump">Go to note →</button>' : ""}
        <button type="button" class="epub-footnote-close" aria-label="Close">Close</button>
      </div>
    `;

    document.body.appendChild(popup);
    this.#el = popup;

    const pad = 12;
    const width = Math.min(420, window.innerWidth - pad * 2);
    popup.style.maxWidth = `${width}px`;

    const box = popup.getBoundingClientRect();
    let left = anchorRect.left + anchorRect.width / 2 - box.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - box.width - pad, left));

    let top = anchorRect.bottom + 8;
    if (top + box.height > window.innerHeight - pad) {
      top = Math.max(pad, anchorRect.top - box.height - 8);
    }

    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
    requestAnimationFrame(() => popup.classList.add("visible"));

    popup.querySelector(".epub-footnote-close")?.addEventListener("click", () => {
      this.hide();
    });
    popup.querySelector(".epub-footnote-jump")?.addEventListener("click", () => {
      this.hide();
      onGoToNote?.();
    });

    this.#onOutsideClick = (e: MouseEvent) => {
      if (this.#el && !this.#el.contains(e.target as Node)) {
        this.hide();
      }
    };
    this.#onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") this.hide();
    };
    setTimeout(() => {
      if (this.#onOutsideClick) {
        document.addEventListener("mousedown", this.#onOutsideClick, true);
      }
      if (this.#onEscape) {
        document.addEventListener("keydown", this.#onEscape);
      }
    }, 0);
  }

  hide(): void {
    if (this.#onOutsideClick) {
      document.removeEventListener("mousedown", this.#onOutsideClick, true);
      this.#onOutsideClick = null;
    }
    if (this.#onEscape) {
      document.removeEventListener("keydown", this.#onEscape);
      this.#onEscape = null;
    }
    if (this.#el) {
      this.#el.remove();
      this.#el = null;
    }
  }

  destroy(): void {
    this.hide();
  }
}
