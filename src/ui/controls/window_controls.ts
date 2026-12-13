/**
 * `GestureDetector` and `SearchController` are imported as values below, so
 * they are already usable as types.
 *
 * @typedef {SplitWindowManager} SplitWindowManager
 * @typedef {ViewerPane} ViewerPane
 */

import { GestureDetector } from "./touch_controls.js";
import { SearchController } from "./search/search_controller.js";
import { ActionButton } from "./action_button.js";
import { RegionSelectController } from "../tools/region_select.js";
import { DrawingController } from "../tools/drawing_controller.js";
import { Config, normalizeEpubTypography } from "../settings/config.js";

import type { GestureDetail } from "./touch_controls.js";
import type { ViewerPane } from "../../viewer/viewpane.js";
import type { EpubPane } from "../../viewer/epub_pane.js";
import type { ReaderPane } from "../../viewer/reader_pane.js";
import type { SplitWindowManager } from "../../viewer/window_manager.js";
export class WindowControls {
  wm: SplitWindowManager;
  gestureDetectors: Map<any, any>;
  searchController: SearchController;
  regionSelectController: RegionSelectController;
  drawingController: DrawingController | null;
  _lastNavKey: string | null;
  _lastNavKeyTime: number;
  actionButton: ActionButton;

  /**
   * @param wm ;
   */
  constructor(wm: SplitWindowManager) {
    this.wm = wm;
    this.gestureDetectors = new Map();
    this.searchController = new SearchController(wm);
    this.regionSelectController = new RegionSelectController(wm);
    this.drawingController = null; // initialized after action button
    this.#createDOM();
    this.drawingController = new DrawingController(wm, this.actionButton);
    this.#setupKeyboardShortcuts();
    this.#bindGestures();

    this._lastNavKey = null;
    this._lastNavKeyTime = 0;
  }

  get activePane() {
    return this.wm.activePane;
  }

  #createDOM() {
    const isEpub = this.wm.document.kind === "epub";
    const tools = [
      {
        id: "search",
        name: "Search",
        icon: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
          <path d="M11.742 10.344a6.5 6.5 0 1 0-1.397 1.398h-.001q.044.06.098.115l3.85 3.85a1 1 0 0 0 1.415-1.414l-3.85-3.85a1 1 0 0 0-.115-.1zM12 6.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0"/>
        </svg>`,
        activate: () => this.showSearch(),
        deactivate: () => {
          if (this.searchController.isActive)
            this.searchController.deactivate();
        },
      },
      ...(!isEpub
        ? [
            {
              id: "drawing",
              name: "Drawing",
              icon: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
                <path d="M12.146.146a.5.5 0 0 1 .708 0l3 3a.5.5 0 0 1 0 .708l-10 10a.5.5 0 0 1-.168.11l-5 2a.5.5 0 0 1-.65-.65l2-5a.5.5 0 0 1 .11-.168zM11.207 2.5 13.5 4.793 14.793 3.5 12.5 1.207zm1.586 3L10.5 3.207 4 9.707V10h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.293z"/>
              </svg>`,
              activate: () => {
                if (this.drawingController?.isActive) {
                  this.drawingController.deactivate();
                } else {
                  this.drawingController?.activate();
                }
              },
              deactivate: () => this.drawingController?.deactivate(),
            },
            {
              id: "crop",
              name: "Crop",
              icon: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
                <path d="M3.5.5A.5.5 0 0 1 4 1v13h13a.5.5 0 0 1 0 1h-2v2a.5.5 0 0 1-1 0v-2H3.5a.5.5 0 0 1-.5-.5V4H1a.5.5 0 0 1 0-1h2V1a.5.5 0 0 1 .5-.5m2.5 3a.5.5 0 0 1 .5-.5h8a.5.5 0 0 1 .5.5v8a.5.5 0 0 1-1 0V4H6.5a.5.5 0 0 1-.5-.5"/>
              </svg>`,
              activate: () => {
                if (this.regionSelectController.isActive) {
                  this.regionSelectController.deactivate();
                } else {
                  this.regionSelectController.activate();
                }
              },
              deactivate: () => this.regionSelectController.deactivate(),
            },
          ]
        : []),
    ];

    this.actionButton = new ActionButton(tools);
  }

  #setupKeyboardShortcuts() {
    window.addEventListener("resize", async () => {
      for (const p of this.wm.panes) {
        await p.refreshAllPages();
      }
      this.searchController?.refresh();
    });

    document.addEventListener("keydown", (e) => {
      // Handle Escape to close drawing mode
      if (e.key === "Escape" && this.drawingController?.isActive) {
        e.preventDefault();
        this.drawingController.deactivate();
        return;
      }

      // Handle Escape to close search (even when in search input)
      if (e.key === "Escape" && this.searchController?.isActive) {
        e.preventDefault();
        this.searchController.deactivate();
        return;
      }

      const activeEl = document.activeElement as HTMLElement;
      const isInputActive =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.isContentEditable);

      const isSearchKey = (e.metaKey || e.ctrlKey) && e.key === "f";

      if (isSearchKey) {
        e.preventDefault();
        this.actionButton.activateToolById("search");
        return;
      }

      if (isInputActive) {
        return;
      }

      const pane = this.activePane;
      const scroller = this.activePane?.scroller;
      if (!pane || !scroller) return;

      // "_" is what shift+minus reports; the zoom-out branch below already
      // handled it but the gate never let it through.
      const isZoomKey =
        (e.metaKey || e.ctrlKey) &&
        (e.key === "+" ||
          e.key === "-" ||
          e.key === "_" ||
          e.key === "=" ||
          e.key === "0");

      const stepY = scroller.clientHeight * 0.15;
      const stepX = scroller.clientWidth * 0.1;

      if (isZoomKey) {
        e.preventDefault();
        if (e.key === "=" || e.key === "+") pane.zoom(0.25);
        else if (e.key === "-" || e.key === "_") pane.zoom(-0.25);
        else if (e.key === "0") {
          if (pane.kind === "epub") {
            const cur = normalizeEpubTypography(Config.get("epub_typography"));
            void Config.set("epub_typography", {
              ...cur,
              fontSize: Config.DEFAULTS.epub_typography.fontSize,
            });
          } else {
            pane.zoomAt?.(1, scroller.clientWidth / 2, scroller.clientHeight / 2);
          }
        }
        return;
      }

      const isPaginatedEpub = pane.kind === "epub" && pane.spreadMode !== 0;

      if (["ArrowDown", "j"].includes(e.key)) {
        e.preventDefault();
        if (isPaginatedEpub) void (pane as EpubPane).nextPage();
        else scroller.scrollBy({ top: stepY, behavior: "instant" });
      } else if (["ArrowUp", "k"].includes(e.key)) {
        e.preventDefault();
        if (isPaginatedEpub) void (pane as EpubPane).prevPage();
        else scroller.scrollBy({ top: -stepY, behavior: "instant" });
      } else if (e.key === "ArrowRight" || e.key === "l") {
        e.preventDefault();
        if (isPaginatedEpub) void (pane as EpubPane).nextPage();
        else scroller.scrollBy({ left: stepX, behavior: "instant" });
      } else if (e.key === "ArrowLeft" || e.key === "h") {
        e.preventDefault();
        if (isPaginatedEpub) void (pane as EpubPane).prevPage();
        else scroller.scrollBy({ left: -stepX, behavior: "instant" });
      } else if (e.key === " " && pane.kind === "epub") {
        e.preventDefault();
        if (e.shiftKey) void (pane as EpubPane).prevPage();
        else void (pane as EpubPane).nextPage();
      }

      if (e.shiftKey && e.key === "J") {
        e.preventDefault();
        pane.scrollToRelative(1);
      } else if (e.shiftKey && e.key === "K") {
        e.preventDefault();
        pane.scrollToRelative(-1);
      } else if (e.key === "PageDown") {
        e.preventDefault();
        pane.scrollToRelative(1);
      } else if (e.key === "PageUp") {
        e.preventDefault();
        pane.scrollToRelative(-1);
      }

      if (e.key === "Tab" && this.wm.isSplit) {
        e.preventDefault();
        this.#switchActivePane();
      }

      if (e.key === "G" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        pane.scrollToBottom();
        this._lastNavKey = null;
        return;
      }

      if (e.key === "g" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        const now = Date.now();
        if (this._lastNavKey === "g" && now - this._lastNavKeyTime < 300) {
          e.preventDefault();
          pane.scrollToTop();
          this._lastNavKey = null;
          return;
        }
        this._lastNavKey = "g";
        this._lastNavKeyTime = now;
        return;
      }

      // Reset sequence tracker on any other key
      this._lastNavKey = null;
    });
  }

  showSearch() {
    if (this.searchController.isActive) {
      this.searchController.deactivate();
    } else {
      this.searchController?.activate();
    }
  }

  #bindGestures() {
    for (const pane of this.wm.panes) {
      if (pane.kind === "pdf") {
        this.#bindGestureToPane(pane as unknown as ViewerPane);
      }
    }
  }

  #bindGestureToPane(pane: ViewerPane) {
    if (this.gestureDetectors.has(pane)) return;

    const gesture = new GestureDetector(pane.paneEl);
    this.gestureDetectors.set(pane, gesture);

    // The detector reports pane-local px; the pane zooms in scroller px.
    const focus = (e: Event) => {
      const { center } = (e as CustomEvent<GestureDetail>).detail;
      const paneRect = pane.paneEl.getBoundingClientRect();
      const scrollerRect = pane.scroller.getBoundingClientRect();
      return {
        x: center.x - (scrollerRect.left - paneRect.left),
        y: center.y - (scrollerRect.top - paneRect.top),
      };
    };
    const ratio = (e: Event) =>
      (e as CustomEvent<GestureDetail>).detail.startScaleRatio ?? 1;

    const events = gesture.getEventTarget();
    events.addEventListener("pinchstart", (e) => {
      this.wm.setActivePane(pane);
      const { x, y } = focus(e);
      pane.beginPinch(x, y);
    });
    events.addEventListener("pinchupdate", (e) => {
      const { x, y } = focus(e);
      pane.updatePinch(ratio(e), x, y);
    });
    events.addEventListener("pinchend", (e) => {
      const { x, y } = focus(e);
      pane.endPinch(ratio(e), x, y);
    });
  }

  #unbindGestureFromPane(pane: ViewerPane) {
    const gesture = this.gestureDetectors.get(pane);
    if (gesture) {
      gesture.destroy?.();
      this.gestureDetectors.delete(pane);
    }
  }

  #switchActivePane() {
    const panes = this.wm.panes;
    if (panes.length < 2) return;

    const currentIndex = panes.indexOf(this.activePane);
    const nextIndex = (currentIndex + 1) % panes.length;
    // setActivePane routes back through updateActivePane below, which is
    // what notifies the per-pane listeners — nothing to do here.
    this.wm.setActivePane(panes[nextIndex]);
  }

  updateActivePane() {
    this.#bindGestures();
    // An active drag tool listens on every pane, so it has to learn about a
    // pane appearing or going away. This runs on split and unsplit too —
    // both set the active pane on their way through.
    this.regionSelectController?.syncPanes();
    this.drawingController?.syncPanes();
    // Notify search controller of pane change
    this.searchController?.onPaneChange();
  }

  onPaneAdded(pane: ViewerPane) {
    this.#bindGestureToPane(pane);
  }

  onPaneRemoved(pane: ViewerPane) {
    this.#unbindGestureFromPane(pane);
  }

  destroy() {
    for (const [pane, gesture] of this.gestureDetectors) {
      gesture.destroy?.();
    }
    this.gestureDetectors.clear();
    this.regionSelectController?.deactivate();
    this.drawingController?.deactivate();
    this.searchController?.destroy();
    this.actionButton?.destroy();
  }
}
