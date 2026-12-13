/**
 * Dispatches tool-button actions (zoom/rotate/split/spread/fit) to the
 * right target (pane or window manager) and keeps the matching icon state
 * (spread, fit, rotate) in sync with the model.
 */

import type { ReaderPane } from "../../../viewer/reader_pane.js";
import type { SplitWindowManager } from "../../../viewer/window_manager.js";
import type { SpreadMode } from "../../../viewer/viewpane.js";
import type { EpubDocumentModel } from "../../../epub/document.js";
import { EpubTypographyPopover } from "../epub_typography.js";
import {
  SPREAD_ICONS,
  SPREAD_TIPS,
  EPUB_SPREAD_TIPS,
  FIT_HORIZONTAL_ICON,
  FIT_VERTICAL_ICON,
} from "./icons.js";
export interface ToolActionOptions {
  wm: SplitWindowManager;
  toolbarTop: HTMLElement;
  toolbarBottom: HTMLElement;
  getPane: () => ReaderPane | null;
}

/** The `data-action` of every button the toolbar carries. */
export type ToolAction =
  | "zoom-in"
  | "zoom-out"
  | "rotate"
  | "split-screen"
  | "horizontal-spread"
  | "fit-width";

export class ToolActions {
  wm: ToolActionOptions["wm"];
  toolbarTop: ToolActionOptions["toolbarTop"];
  toolbarBottom: ToolActionOptions["toolbarBottom"];
  getPane: ToolActionOptions["getPane"];
  _cumulativeRotation: number;
  _lastRotateClick: number;
  _rotateClickTimeout: ReturnType<typeof setTimeout> | null;
  _typographyPopover: EpubTypographyPopover | null;

  /**
   * @param {Object} opts
   * @param {{isSplit: boolean, split: () => void, unsplit: () => void}} opts.wm
   * @param {HTMLElement} opts.toolbarTop
   * @param {HTMLElement} opts.toolbarBottom
   * @param {() => any} opts.getPane  Lazily resolves the active pane.
   */
  constructor({ wm, toolbarTop, toolbarBottom, getPane }: ToolActionOptions) {
    this.wm = wm;
    this.toolbarTop = toolbarTop;
    this.toolbarBottom = toolbarBottom;
    this.getPane = getPane;

    this._cumulativeRotation = 0;
    this._lastRotateClick = 0;
    this._rotateClickTimeout = null;
    this._typographyPopover =
      this.wm.document.kind === "epub"
        ? new EpubTypographyPopover(
            (this.wm.document as EpubDocumentModel).isFixedLayout,
          )
        : null;
  }

  handle(action: ToolAction) {
    const pane = this.getPane();
    switch (action) {
      case "zoom-in":
        pane.zoom(0.25);
        break;
      case "zoom-out":
        pane.zoom(-0.25);
        break;
      case "rotate":
        if (this.wm.document.kind === "epub") {
          const btn = this.toolbarTop.querySelector(
            '[data-action="rotate"]',
          ) as HTMLElement | null;
          if (btn) this._typographyPopover?.toggle(btn);
        } else {
          this.#handleRotateClick();
        }
        break;
      case "split-screen":
        if (!this.wm.isSplit) {
          this.wm.split();
        } else {
          this.wm.unsplit();
        }
        break;
      case "horizontal-spread":
        this.#spread();
        break;
      case "fit-width": {
        const fitMode = pane.fit();
        this.#updateFitIcon(fitMode);
        break;
      }
    }
  }

  /** Called when the active pane changes — sync rotate & spread icons. */
  syncWithPane() {
    const pane = this.getPane();
    if (!pane) return;
    this._cumulativeRotation = pane.rotation;
    this.#updateRotateIcon();
    this.#updateSpreadIcon(pane.spreadMode);
  }

  destroy() {
    this._typographyPopover?.destroy();
    this._typographyPopover = null;
  }

  #spread() {
    if (!this.wm.isSplit || this.wm.document.kind === "epub") {
      const newMode = this.getPane().spread();
      this.#updateSpreadIcon(newMode);
    }
  }

  /**
   * Swap in the glyph for `mode` — the three states are three SVGs, not one
   * `<img>` with its `src` rewritten. State also goes to `data-tip-desc`,
   * which is where the toolbar's own tooltip reads from; a native `title`
   * would stack a second tooltip on top of it.
   */
  #updateSpreadIcon(mode: SpreadMode) {
    const btn = this.toolbarTop.querySelector(
      '[data-action="horizontal-spread"]',
    ) as HTMLElement;
    const inner = btn?.querySelector(".inner");
    if (!inner) return;

    inner.innerHTML = SPREAD_ICONS[mode];
    btn.dataset.tipDesc =
      this.wm.document.kind === "epub"
        ? EPUB_SPREAD_TIPS[mode]
        : SPREAD_TIPS[mode];
  }

  /** Same swap as the spread icon, for the two fit states. */
  #updateFitIcon(fitMode: number) {
    const btn = this.toolbarBottom.querySelector(
      '[data-action="fit-width"]',
    ) as HTMLElement;
    const inner = btn.querySelector(".inner");
    if (!inner) return;

    const horizontal = fitMode === 1;
    inner.innerHTML = horizontal ? FIT_HORIZONTAL_ICON : FIT_VERTICAL_ICON;
    btn.dataset.tipDesc = horizontal
      ? "Fit horizontal — click to fit vertical"
      : "Fit vertical — click to fit horizontal";
    btn.classList.toggle("active", horizontal);
  }

  #handleRotateClick() {
    const pane = this.getPane();
    const now = Date.now();
    if (this._rotateClickTimeout) {
      clearTimeout(this._rotateClickTimeout);
      this._rotateClickTimeout = null;
    }

    if (now - this._lastRotateClick < 250) {
      // Double-click — reset rotation to 0°
      pane.resetRotation();
      this._cumulativeRotation = 0;
      this.#updateRotateIcon();
      this._lastRotateClick = 0;
    } else {
      // Single-click — wait to distinguish from double-click
      this._lastRotateClick = now;
      this._rotateClickTimeout = setTimeout(() => {
        this._rotateClickTimeout = null;
        pane.rotate();
        this._cumulativeRotation += 90;
        this.#updateRotateIcon();
      }, 250);
    }
  }

  #updateRotateIcon() {
    const btn = this.toolbarTop.querySelector('[data-action="rotate"]');
    const icon = btn?.querySelector(".rotate-icon") as HTMLElement;
    if (!icon) return;

    icon.style.transform = `rotate(${this._cumulativeRotation}deg)`;
    btn.classList.toggle("active", this.getPane().rotation !== 0);
  }
}
