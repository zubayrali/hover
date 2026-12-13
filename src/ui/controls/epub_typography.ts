import {
  Config,
  normalizeEpubTypography,
} from "../settings/config.js";

import type {
  EpubFlowMode,
  EpubFontFamily,
  EpubTextAlign,
  EpubTypography,
} from "../settings/config.js";

export interface TypographyControlsOptions {
  isFixedLayout?: boolean;
  showHeader?: boolean;
}

/**
 * Render live EPUB typography controls bound to `Config("epub_typography")`.
 * Shared by both the floating `Aa` popover and the Settings modal.
 */
export function renderEpubTypographyControls(
  container: HTMLElement,
  opts: TypographyControlsOptions = {},
): () => void {
  const isFixedLayout = Boolean(opts.isFixedLayout);
  const showHeader = opts.showHeader ?? true;

  const getTypo = () => normalizeEpubTypography(Config.get("epub_typography"));
  const update = (patch: Partial<EpubTypography>) => {
    const next = normalizeEpubTypography({ ...getTypo(), ...patch });
    void Config.set("epub_typography", next);
  };

  container.innerHTML = `
    ${
      showHeader
        ? `<div class="epub-typo-header">
            <span class="epub-typo-title">Typography</span>
            <button type="button" class="epub-typo-reset" data-action="reset">Reset</button>
          </div>`
        : ""
    }
    ${
      isFixedLayout
        ? `<div class="epub-typo-fxl-banner">Fixed-layout book — use + / − to zoom pages.</div>`
        : ""
    }
    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row"><span>Layout</span></div>
      <div class="epub-typo-segmented" data-field="flow">
        <button type="button" class="epub-typo-seg-btn" data-value="continuous">Scroll</button>
        <button type="button" class="epub-typo-seg-btn" data-value="paginated-single">1 Page</button>
        <button type="button" class="epub-typo-seg-btn" data-value="paginated-spread">2 Pages</button>
      </div>
    </div>

    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row">
        <span>Font Size</span>
        <span data-display="fontSize"></span>
      </div>
      <div class="epub-typo-stepper">
        <button type="button" class="epub-typo-step-btn" data-step="font-down">A−</button>
        <span class="epub-typo-step-val" data-display="fontSizeVal"></span>
        <button type="button" class="epub-typo-step-btn" data-step="font-up">A+</button>
      </div>
    </div>

    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row"><span>Font Family</span></div>
      <div class="epub-typo-segmented" data-field="fontFamily">
        <button type="button" class="epub-typo-seg-btn" data-value="publisher">Original</button>
        <button type="button" class="epub-typo-seg-btn" data-value="serif">Serif</button>
        <button type="button" class="epub-typo-seg-btn" data-value="sans">Sans</button>
        <button type="button" class="epub-typo-seg-btn" data-value="mono">Mono</button>
      </div>
    </div>

    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row">
        <span>Line Spacing</span>
        <span data-display="lineHeight"></span>
      </div>
      <input type="range" class="epub-typo-slider" data-range="lineHeight" min="1.2" max="2.2" step="0.05" />
    </div>

    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row">
        <span>Page Width</span>
        <span data-display="pageWidth"></span>
      </div>
      <input type="range" class="epub-typo-slider" data-range="pageWidth" min="520" max="1100" step="40" />
    </div>

    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row">
        <span>Margins</span>
        <span data-display="margin"></span>
      </div>
      <input type="range" class="epub-typo-slider" data-range="margin" min="16" max="96" step="8" />
    </div>

    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row">
        <span>Paragraph Spacing</span>
        <span data-display="paragraphSpacing"></span>
      </div>
      <input type="range" class="epub-typo-slider" data-range="paragraphSpacing" min="0" max="2" step="0.25" />
    </div>

    <div class="epub-typo-group ${isFixedLayout ? "epub-typo-disabled" : ""}">
      <div class="epub-typo-label-row"><span>Alignment</span></div>
      <div class="epub-typo-segmented" data-field="textAlign">
        <button type="button" class="epub-typo-seg-btn" data-value="publisher">Auto</button>
        <button type="button" class="epub-typo-seg-btn" data-value="left">Left</button>
        <button type="button" class="epub-typo-seg-btn" data-value="justify">Justify</button>
      </div>
    </div>
  `;

  const syncDom = (t: EpubTypography) => {
    const setText = (key: string, text: string) => {
      const el = container.querySelector(`[data-display="${key}"]`);
      if (el) el.textContent = text;
    };
    setText("fontSize", `${t.fontSize}px`);
    setText("fontSizeVal", `${t.fontSize}px`);
    setText("lineHeight", t.lineHeight.toFixed(2));
    setText("pageWidth", `${t.pageWidth}px`);
    setText("margin", `${t.margin}px`);
    setText("paragraphSpacing", `${t.paragraphSpacing.toFixed(2)}em`);

    const syncSegmented = (field: string, value: string) => {
      container
        .querySelectorAll<HTMLButtonElement>(`[data-field="${field}"] .epub-typo-seg-btn`)
        .forEach((btn) => {
          btn.classList.toggle("active", btn.dataset.value === value);
        });
    };
    syncSegmented("flow", t.flow);
    syncSegmented("fontFamily", t.fontFamily);
    syncSegmented("textAlign", t.textAlign);

    const syncRange = (field: string, value: number) => {
      const input = container.querySelector<HTMLInputElement>(
        `input[data-range="${field}"]`,
      );
      if (input) input.value = String(value);
    };
    syncRange("lineHeight", t.lineHeight);
    syncRange("pageWidth", t.pageWidth);
    syncRange("margin", t.margin);
    syncRange("paragraphSpacing", t.paragraphSpacing);
  };

  syncDom(getTypo());

  container.addEventListener("click", (e) => {
    const target = (e.target as Element).closest<HTMLElement>(
      "[data-action], [data-step], .epub-typo-seg-btn",
    );
    if (!target) return;

    if (target.dataset.action === "reset") {
      void Config.set("epub_typography", structuredClone(Config.DEFAULTS.epub_typography));
      return;
    }
    if (target.dataset.step === "font-up") {
      update({ fontSize: getTypo().fontSize + 1 });
      return;
    }
    if (target.dataset.step === "font-down") {
      update({ fontSize: getTypo().fontSize - 1 });
      return;
    }
    if (target.classList.contains("epub-typo-seg-btn")) {
      const group = target.closest<HTMLElement>("[data-field]");
      const field = group?.dataset.field;
      const val = target.dataset.value;
      if (!field || !val) return;
      if (field === "flow") update({ flow: val as EpubFlowMode });
      else if (field === "fontFamily") update({ fontFamily: val as EpubFontFamily });
      else if (field === "textAlign") update({ textAlign: val as EpubTextAlign });
    }
  });

  container.addEventListener("input", (e) => {
    const input = e.target as HTMLInputElement;
    const field = input?.dataset?.range;
    if (!field) return;
    const num = Number(input.value);
    if (!Number.isFinite(num)) return;
    if (field === "lineHeight") update({ lineHeight: num });
    else if (field === "pageWidth") update({ pageWidth: num });
    else if (field === "margin") update({ margin: num });
    else if (field === "paragraphSpacing") update({ paragraphSpacing: num });
  });

  return Config.subscribe("epub_typography", (next) => {
    syncDom(normalizeEpubTypography(next));
  });
}

/**
 * Floating `Aa` typography popover anchored beside Hover's floating toolbar.
 */
export class EpubTypographyPopover {
  #el: HTMLDivElement | null = null;
  #unsubscribe: (() => void) | null = null;
  #onOutsideClick: ((e: MouseEvent) => void) | null = null;
  #onEscape: ((e: KeyboardEvent) => void) | null = null;
  #anchorEl: HTMLElement | null = null;
  #isFixedLayout: boolean;

  constructor(isFixedLayout = false) {
    this.#isFixedLayout = isFixedLayout;
  }

  get isOpen(): boolean {
    return this.#el !== null;
  }

  toggle(anchorEl: HTMLElement): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open(anchorEl);
    }
  }

  open(anchorEl: HTMLElement): void {
    this.close();
    this.#anchorEl = anchorEl;

    const el = document.createElement("div");
    el.className = "epub-typography-popover";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "EPUB Typography");
    this.#unsubscribe = renderEpubTypographyControls(el, {
      isFixedLayout: this.#isFixedLayout,
      showHeader: true,
    });
    document.body.appendChild(el);
    this.#el = el;

    this.#position(anchorEl, el);
    requestAnimationFrame(() => el.classList.add("visible"));

    this.#onOutsideClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (this.#el?.contains(t) || this.#anchorEl?.contains(t)) return;
      this.close();
    };
    this.#onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") this.close();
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

  #position(anchorEl: HTMLElement, el: HTMLElement): void {
    const rect = anchorEl.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const pad = 12;

    let left = rect.left - box.width - 14;
    if (left < pad) left = Math.min(window.innerWidth - box.width - pad, rect.right + 14);
    let top = rect.top + rect.height / 2 - box.height / 2;
    top = Math.max(pad, Math.min(window.innerHeight - box.height - pad, top));

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  close(): void {
    if (this.#onOutsideClick) {
      document.removeEventListener("mousedown", this.#onOutsideClick, true);
      this.#onOutsideClick = null;
    }
    if (this.#onEscape) {
      document.removeEventListener("keydown", this.#onEscape);
      this.#onEscape = null;
    }
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#el?.remove();
    this.#el = null;
  }

  destroy(): void {
    this.close();
  }
}
