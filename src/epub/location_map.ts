/**
 * Character-weighted virtual location map across EPUB spine sections.
 *
 * Gives every `(spineIndex, sectionFraction)` a smooth, deterministic
 * `1..totalLocations` number and `0..1` normalized progress that stays stable
 * across font-size changes and Continuous <-> Paginated mode switches.
 */

const DEFAULT_CHARS_PER_LOCATION = 1500;

export class EpubLocationMap {
  readonly #weights: number[];
  readonly #starts: number[];
  readonly totalLocations: number;

  constructor(
    sectionSizes: number[],
    charsPerLocation = DEFAULT_CHARS_PER_LOCATION,
  ) {
    const unit = Math.max(1, charsPerLocation);
    this.#weights = sectionSizes.map((size) => {
      const safeSize = Number.isFinite(size) && size > 0 ? size : 0;
      return Math.max(1, Math.round(safeSize / unit));
    });
    this.#starts = [];
    let running = 0;
    for (const weight of this.#weights) {
      this.#starts.push(running);
      running += weight;
    }
    this.totalLocations = Math.max(1, running);
  }

  get sectionCount(): number {
    return this.#weights.length;
  }

  weightFor(spineIndex: number): number {
    if (this.#weights.length === 0) return 1;
    const idx = Math.max(0, Math.min(this.#weights.length - 1, spineIndex));
    return this.#weights[idx];
  }

  progressFor(spineIndex: number, fraction: number): number {
    if (this.#weights.length === 0) return 0;
    const idx = Math.max(0, Math.min(this.#weights.length - 1, spineIndex));
    const f = Number.isFinite(fraction)
      ? Math.max(0, Math.min(1, fraction))
      : 0;
    const raw = (this.#starts[idx] + this.#weights[idx] * f) / this.totalLocations;
    return Math.max(0, Math.min(1, raw));
  }

  locationFor(spineIndex: number, fraction: number): number {
    if (this.#weights.length === 0) return 1;
    const idx = Math.max(0, Math.min(this.#weights.length - 1, spineIndex));
    const f = Number.isFinite(fraction)
      ? Math.max(0, Math.min(1, fraction))
      : 0;
    // Start of section `idx` maps to `starts[idx] + 1`; end maps to `starts[idx] + weight`.
    const offset = Math.min(
      this.#weights[idx] - 1,
      Math.floor(f * this.#weights[idx]),
    );
    const loc = this.#starts[idx] + 1 + offset;
    return Math.max(1, Math.min(this.totalLocations, loc));
  }

  positionForLocation(location: number): { spineIndex: number; fraction: number } {
    if (this.#weights.length === 0) return { spineIndex: 0, fraction: 0 };
    const clamped = Number.isFinite(location)
      ? Math.max(1, Math.min(this.totalLocations, Math.round(location)))
      : 1;
    const zeroBased = clamped - 1;
    for (let i = 0; i < this.#weights.length; i++) {
      const start = this.#starts[i];
      const weight = this.#weights[i];
      if (zeroBased < start + weight || i === this.#weights.length - 1) {
        const within = zeroBased - start;
        const fraction = weight <= 1 ? 0 : Math.min(1, Math.max(0, within / weight));
        return { spineIndex: i, fraction };
      }
    }
    return { spineIndex: this.#weights.length - 1, fraction: 1 };
  }

  positionForProgress(progress: number): { spineIndex: number; fraction: number } {
    if (this.#weights.length === 0) return { spineIndex: 0, fraction: 0 };
    const p = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
    const target = p * this.totalLocations;
    for (let i = 0; i < this.#weights.length; i++) {
      const start = this.#starts[i];
      const weight = this.#weights[i];
      if (target <= start + weight || i === this.#weights.length - 1) {
        const fraction = Math.max(0, Math.min(1, (target - start) / weight));
        return { spineIndex: i, fraction };
      }
    }
    return { spineIndex: this.#weights.length - 1, fraction: 1 };
  }
}
