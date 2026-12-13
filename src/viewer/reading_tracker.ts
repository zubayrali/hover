import { addActiveReadingSeconds } from "../platform/library_store.js";
import { localDateKey } from "../platform/reading_stats_logic.js";

const TICK_MS = 5000;
const IDLE_CUTOFF_MS = 60_000;
const FLUSH_THRESHOLD_SECONDS = 15;

/**
 * Tracks honest, local active reading time while a document is open.
 *
 * Only counts time when `document.visibilityState === "visible"` and the
 * reader interacted within the last 60 seconds, flushing in small batches
 * and on tab hide/close so idle background tabs never inflate stats.
 */
export class ActiveReadingTracker {
  #docId: string;
  #lastActivityAt = Date.now();
  #lastTickAt = Date.now();
  #bufferedSeconds = 0;
  #timer: ReturnType<typeof setInterval> | null = null;
  #destroyed = false;

  constructor(docId: string) {
    this.#docId = docId;
  }

  start(): void {
    this.#lastActivityAt = Date.now();
    this.#lastTickAt = Date.now();
    document.addEventListener("scroll", this.#markActive, true);
    document.addEventListener("wheel", this.#markActive, { passive: true });
    document.addEventListener("keydown", this.#markActive);
    document.addEventListener("pointerdown", this.#markActive);
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    window.addEventListener("pagehide", this.#onPageHide);

    this.#timer = setInterval(() => this.#tick(), TICK_MS);
  }

  markActive(): void {
    this.#lastActivityAt = Date.now();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#flush();
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    document.removeEventListener("scroll", this.#markActive, true);
    document.removeEventListener("wheel", this.#markActive);
    document.removeEventListener("keydown", this.#markActive);
    document.removeEventListener("pointerdown", this.#markActive);
    document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    window.removeEventListener("pagehide", this.#onPageHide);
  }

  #markActive = () => {
    this.#lastActivityAt = Date.now();
  };

  #onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      this.#tick();
      this.#flush();
    } else {
      this.#lastTickAt = Date.now();
      this.#lastActivityAt = Date.now();
    }
  };

  #onPageHide = () => {
    this.#tick();
    this.#flush();
  };

  #tick(): void {
    const now = Date.now();
    const elapsedMs = Math.min(TICK_MS * 2, Math.max(0, now - this.#lastTickAt));
    this.#lastTickAt = now;

    if (document.visibilityState !== "visible") return;
    if (now - this.#lastActivityAt > IDLE_CUTOFF_MS) return;

    this.#bufferedSeconds += elapsedMs / 1000;
    if (this.#bufferedSeconds >= FLUSH_THRESHOLD_SECONDS) {
      this.#flush();
    }
  }

  #flush(): void {
    const whole = Math.floor(this.#bufferedSeconds);
    if (whole <= 0) return;
    this.#bufferedSeconds -= whole;
    void addActiveReadingSeconds(localDateKey(), whole, this.#docId).catch(
      () => {},
    );
  }
}
