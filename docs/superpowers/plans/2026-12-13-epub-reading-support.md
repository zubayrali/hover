# Full EPUB Reading Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add full EPUB 2 & EPUB 3 reading support to Hover with parity to its PDF reading experience—continuous vertical scroll by default plus switchable 1-page / 2-page paginated spreads, live typography controls, CFI-anchored highlights & notes, chapter-ranged search, TOC tree, split view, night mode, wallpapers, and persistent new-tab resume.

**Architecture:** Use `foliate-js@1.0.1` for EPUB 2/3 ZIP/OPF/NAV/NCX parsing, obfuscated fonts, EPUB CFI locators, SVG `Overlayer` highlights, and paginated/fixed-layout rendering, paired with a Hover-native lazy-mounted vertical chapter stack (`ContinuousEpubRenderer`) for true whole-book continuous scrolling. Introduce narrow `ReaderDocument` and `ReaderPane` seams so `SplitWindowManager` and Hover's UI chrome work identically across PDF and EPUB without loading PDFium WASM for EPUB tabs.

**Tech Stack:** Vanilla TypeScript (ES2022/ESNext), Vite 7, Bun (`bun test`), `foliate-js@1.0.1` (MIT), IndexedDB (`fake-indexeddb` in tests), Chrome/Firefox/Safari MV3 extension targets.

**Spec:** `docs/superpowers/specs/2026-12-13-epub-reading-support-design.md`

## Global Constraints

- Extension MV3 CSP is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'` — zero runtime `eval`, zero CDN scripts, all EPUB engine code bundled via Vite (`target: "esnext"`).
- Opening an EPUB must never load or initialize `pdfium.wasm` (`initPdfium()`).
- Strip `<script>` tags, inline `on*` event handler attributes, and `javascript:` URLs in EPUB chapter DOMs before mounting (defense-in-depth).
- Revoke every `blob:` URL created for an EPUB on `EpubDocumentModel.close()`.
- `bun run check` (`tsc` across all 4 tsconfigs + `bun run check:layers` + `bun test`) must pass with zero regressions on existing PDF tests and snapshots.
- `src/analysis/` must not import from `src/pdf/` or `src/epub/`.
- Keep `manifest.json` `name` as `"Hover PDF"`; update in-app file pickers and recents copy to format-neutral labels (`"Open File"`, `"Choose File…"`, `"Recent Documents"`, `"Open a PDF or EPUB"`).
- Pin `foliate-js@1.0.1` (MIT, published 2025-04-21).
- `bun run build:chrome` and `bun run build:firefox` must succeed cleanly.

## Review Focus

1. **Missing or generic EPUB MIME types**: Browsers frequently provide `file.type === ""` or `"application/octet-stream"` for `.epub` files (and remote URLs may omit `.epub` in the path). Format detection must succeed via extension and ZIP/`mimetype` magic sniffing while rejecting non-PDF/non-EPUB files with a clear error. *(Pinned in Task 1)*
2. **Untrusted EPUB markup**: Chapters containing `<script>`, `<svg onload=...>`, `<a href="javascript:...">`, or mixed-case `OnClick` attributes must be sanitized cleanly without corrupting valid XHTML, inline SVG graphics, or MathML. *(Pinned in Task 2)*
3. **Real-world EPUB TOC & href quirks**: EPUB 2 NCX-only books, nested sub-chapters, percent-encoded `#fragment` hrefs (`ch%201.xhtml#s2`), and books with an empty TOC or cover-only first chapter must build a valid outline and non-NaN `1..N` location map. *(Pinned in Task 3)*
4. **Legacy IndexedDB records & per-book position isolation**: Existing PDF `PendingRecord`, `RecentDocument`, and `ReadingPosition` records lacking `format`/`kind` must continue to load unchanged, and switching between two local EPUBs in Recents must restore each book's own CFI rather than applying Book A's CFI to Book B. *(Pinned in Task 1 & Task 7)*
5. **Typography bounds, night-mode inline overrides & textless-page CFI fallback**: Out-of-range typography inputs must clamp safely, night mode must override publisher inline `background:#fff;color:#000` without hiding images, and switching flow modes on a cover-image-only chapter (no selectable text Range) must fall back cleanly to `{ spineIndex, fraction }`. *(Pinned in Task 2 & Task 6)*

---

## File Structure

### New Files
- `src/platform/format.ts` — `DocumentFormat` type and MIME/extension/magic-byte detection for PDF and EPUB.
- `src/types/foliate.d.ts` — TypeScript ambient declarations for `foliate-js` modules used by `src/epub/`.
- `src/model/reader_doc.ts` — `ReaderDocument` shared interface implemented by `PDFDocumentModel` and `EpubDocumentModel`.
- `src/viewer/reader_pane.ts` — `ReaderPane` and `SplitPaneSeed` shared interfaces implemented by `ViewerPane` and `EpubPane`.
- `src/epub/sanitize.ts` — Chapter HTML/XHTML sanitizer stripping `<script>`, `on*` attributes, and `javascript:` URLs.
- `src/epub/theme_css.ts` — Pure CSS generator for EPUB chapter iframes (typography + day/night mode).
- `src/epub/location_map.ts` — Character-weighted `1..N` virtual location & normalized `0..1` progress mapper across spine sections.
- `src/epub/annotation_store.ts` — IndexedDB-backed CFI annotation store + Markdown/JSON exporter.
- `src/epub/search.ts` — Full-book and chapter-ranged EPUB text index and search matcher.
- `src/epub/document.ts` — `EpubDocumentModel` wrapping `foliate-js` (`EPUB`, `epubcfi`, ZIP loader), outline builder, blob URL tracker, annotations, and search.
- `src/epub/iframe_bridge.ts` — Shared chapter iframe event bridge (keyboard forwarding, selection-to-host-rect conversion, internal/external/footnote link interception).
- `src/epub/continuous_renderer.ts` — Hover-native lazy-mounted vertical chapter-card stack with anchor-preserving `ResizeObserver` height settling and `Overlayer` highlights.
- `src/epub/paginated_renderer.ts` — `foliate-js` `Paginator` (1-page & 2-page spread) and `FixedLayout` host with click/wheel/keyboard page turning and `Overlayer` highlights.
- `src/epub/annotation_controller.ts` — Connects iframe text selection + `Overlayer` clicks to Hover's `AnnotationToolbar`, `CommentInput`, and `CommentDisplay`.
- `src/viewer/epub_pane.ts` — `EpubPane` implementing `ReaderPane`, coordinating flow mode switching (`0`/`1`/`2`), typography subscriptions, split seeds, and scroll-back history.
- `src/ui/controls/epub_typography.ts` — Floating `Aa` typography popover + reusable Settings panel renderer bound to `Config("epub_typography")`.
- `src/ui/controls/footnote_popup.ts` — Inline EPUB 3 footnote preview popover with jump-to-note action.
- `styles/epub.css` — Paper card styling (continuous & paginated), typography popover, footnote popover, and EPUB night-mode rules.
- `test/support/epub_fixture.ts` — Zero-dependency programmatic ZIP builder producing valid minimal EPUB 2 (NCX) and EPUB 3 (NAV, footnotes, scripts, cover) buffers.
- `test/epub/format_ingest.test.ts`, `test/epub/typography.test.ts`, `test/epub/document.test.ts`, `test/epub/annotations.test.ts`, `test/epub/search.test.ts`, `test/epub/renderer_helpers.test.ts`.

### Modified Files
- `package.json` — Add `foliate-js@1.0.1`.
- `src/platform/ingest.ts` — Multi-format `PendingRecord` / `RecentDocument`, union `ReadingPosition`, per-document reading position storage (`reading-position:<docId>`), EPUB-accepting `ingestFile()`.
- `src/viewer/reading_position_state.ts` — Validators for both PDF and EPUB reading positions.
- `src/viewer/reading_position.ts` — Format-aware capture/restore (PDF anchor vs EPUB CFI) with per-document lookup.
- `background.ts` — Support fetching `.epub` URLs in `FETCH_URL_TO_PENDING` without forcing `.pdf` suffix or PDF-only magic check.
- `src/ui/settings/config.ts` — Add `epub_typography` config key, defaults, and clamping helper.
- `src/model/doc.ts` — Declare `kind = "pdf"` and `getDisplayMetadata()` to satisfy `ReaderDocument`.
- `src/viewer/viewpane.ts` — Declare `kind = "pdf"`, `getProgress()`, `navigateToOutlineItem()`, `navigateToAnnotation()`, `captureSplitSeed()`, `applySplitSeed()`.
- `src/viewer/window_manager.ts` — Accept `ReaderDocument`, instantiate `ViewerPane` or `EpubPane`, use `captureSplitSeed()`/`applySplitSeed()`.
- `src/ui/controls/scroll_back_button.ts` — Support optional custom `onBack` callback & label (used by paginated EPUB CFI jumps).
- `src/ui/controls/floating_toolbar/` (`index.ts`, `toolbar_dom.ts`, `tool_actions.ts`, `drag_controller.ts`, `jump_popup.ts`, `icons.ts`) — Wire EPUB `Aa` button in `rotate` slot, EPUB spread icons/tooltips, paced vertical drag in paginated mode, and location jump label.
- `src/ui/controls/navigation_tree.ts` — Route clicks via `pane.navigateToOutlineItem` / `pane.navigateToAnnotation` and map EPUB annotations onto chapters cleanly.
- `src/ui/controls/progress_bar.ts` — Use `pane.getProgress()` and EPUB outline chapter fractions.
- `src/ui/controls/search/search_controller.ts` & `search_bar.ts` — Branch search execution & highlight focusing on `doc.kind === "epub"`.
- `src/ui/controls/window_controls.ts` — Hide PDF-only Drawing/Crop tools on EPUB; add `⌘+`/`⌘-`/`⌘0` font-size shortcuts and paginated arrow/VIM key handling.
- `src/ui/settings/settings.ts` — Add "EPUB Typography" settings section.
- `src/ui/controls/file_menu.ts` — Accept PDF+EPUB on Open File + global drag-and-drop; adapt Save a Copy (plus Export Highlights Markdown/JSON), Document Info, Print, and PDF-only actions for EPUB.
- `src/ui/controls/home_button.ts`, `src/ui/controls/empty_state.ts`, `popup.ts`, `popup.html`, `styles/home_button.css`, `styles/index.css` — Format-neutral file pickers, EPUB badge in recents, drag-and-drop on empty state, import `epub.css`.
- `src/main.ts` — Dispatch `PDFDocumentModel` vs `EpubDocumentModel` by detected format without loading PDFium on EPUB; skip `initializeTrail` on EPUB.

---

### Task 1: Format Detection, EPUB Fixture Helper & Multi-Format Ingest Persistence

**Files:**
- Create: `src/platform/format.ts`
- Create: `test/support/epub_fixture.ts`
- Create: `test/epub/format_ingest.test.ts`
- Modify: `src/platform/ingest.ts`
- Modify: `src/viewer/reading_position_state.ts`
- Modify: `background.ts`

**Interfaces:**
- Produces in `src/platform/format.ts`:
  - `export type DocumentFormat = "pdf" | "epub";`
  - `export function detectFormatFromBuffer(data: ArrayBuffer, name?: string, mimeType?: string): DocumentFormat | null;`
  - `export function detectFormatFromFile(file: File, data?: ArrayBuffer): DocumentFormat | null;`
  - `export function isSupportedFile(file: File): boolean;`
- Produces in `src/platform/ingest.ts`:
  - `PendingRecord` with optional `format?: DocumentFormat`
  - `RecentDocument` with optional `format?: DocumentFormat`
  - `PdfReadingPosition`, `EpubReadingPosition`, union `ReadingPosition`
  - `export function documentStorageKey(name: string, size: number, url?: string | null): string;`
  - `export function readDocumentReadingPosition(docKey: string): Promise<ReadingPosition | null>;`
  - `export function saveDocumentReadingPosition(docKey: string, position: ReadingPosition): Promise<void>;`
  - `export const resolveDocumentSource = resolvePdfSource;` (keeping `resolvePdfSource` exported)
- Produces in `src/viewer/reading_position_state.ts`:
  - `isRestorableReadingPosition(value, name, size): value is PdfReadingPosition` (unchanged contract for existing tests)
  - `export function isRestorableEpubReadingPosition(value: unknown, documentName: string, documentSize: number): value is EpubReadingPosition;`
- Produces in `test/support/epub_fixture.ts`:
  - `export interface EpubFixtureOptions { version?: 2 | 3; title?: string; author?: string; chapters?: Array<{ id: string; title: string; href?: string; bodyHtml: string }>; includeToc?: boolean; prePaginated?: boolean; }`
  - `export function buildMinimalEpub(options?: EpubFixtureOptions): ArrayBuffer;`

- [ ] **Step 1: Write failing tests in `test/epub/format_ingest.test.ts` and fixture builder in `test/support/epub_fixture.ts`**

Create `test/support/epub_fixture.ts` implementing a minimal uncompressed (`STORE`, method 0) ZIP writer producing valid EPUB 2 (`toc.ncx`) and EPUB 3 (`nav.xhtml`) archives with `mimetype` (`application/epub+zip`) as the first entry, `META-INF/container.xml`, `OEBPS/content.opf`, TOC file, and chapter XHTML files.

Write `test/epub/format_ingest.test.ts` covering:
- `detectFormatFromBuffer` returns `"pdf"` for `%PDF-1.4...`, `"epub"` for `buildMinimalEpub()`, `"epub"` for `.epub` with empty/octet-stream MIME (Review Focus #1), and `null` for plain text / corrupt non-PDF non-EPUB bytes.
- `ingestFile` accepts an `.epub` `File` with `type: ""` and `type: "application/octet-stream"`, persists it as `LAST_OPENED_KEY` with `format: "epub"`, and restores it via `resolvePdfSource()` after pending consumption.
- Mixed PDF + EPUB files appear in `listRecentDocuments()` with accurate `format` fields; legacy records stored without `format` still open cleanly as `"pdf"` (Review Focus #4).
- `saveDocumentReadingPosition` / `readDocumentReadingPosition` store independent `EpubReadingPosition` records for Book A and Book B without cross-contaminating, and `isRestorableEpubReadingPosition` rejects mismatched `documentName`, mismatched `documentSize`, or empty `cfi` (Review Focus #4).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test test/epub/format_ingest.test.ts`
Expected: FAIL (missing `src/platform/format.ts` and new ingest exports).

- [ ] **Step 3: Implement `src/platform/format.ts`, update `src/platform/ingest.ts`, `src/viewer/reading_position_state.ts`, and `background.ts`**

- In `src/platform/format.ts`: detect `%PDF-` at byte 0 for PDF; detect `PK\x03\x04` plus `application/epub+zip` in the first ~128 bytes (or `.epub` filename / `application/epub+zip` MIME) for EPUB.
- In `src/platform/ingest.ts`:
  - Update `ingestFile(file)` to read `ArrayBuffer`, call `detectFormatFromFile(file, arrayBuffer)`, throw `"Unsupported file type — choose a PDF or EPUB"` if `null`, and store `format` on `PendingRecord` and `RecentDocument`.
  - Add `documentStorageKey`, `readDocumentReadingPosition`, `saveDocumentReadingPosition` storing under `reading-position:<docKey>` (and also updating `LAST_READING_POSITION_KEY` when saving via `saveLastReadingPosition` so existing PDF tests pass unchanged).
  - Do NOT wipe per-book reading positions on `ingestFile()` for other books; only clear `LAST_READING_POSITION_KEY` as before.
  - Detect format on URL fetches in `resolvePdfSource()` via `detectFormatFromBuffer(data, name)`.
- In `src/viewer/reading_position_state.ts`: keep `isRestorableReadingPosition` for PDF (`kind === undefined || kind === "pdf"`) and add `isRestorableEpubReadingPosition` validating `kind === "epub"`, non-empty string `cfi`, integer `spineIndex >= 0`, finite `fraction` in `[0, 1]`.
- In `background.ts`: update `extractFilename(url)` so `.epub` URLs keep `.epub` (not `.epub.pdf`) and update `FETCH_URL_TO_PENDING` so EPUB ZIP magic (`PK\x03\x04`) or `.epub` URLs are parked with `format: "epub"`.

- [ ] **Step 4: Run tests and checks**

Run: `bun test test/epub/format_ingest.test.ts test/ingest_persistence.test.ts && bun run typecheck`
Expected: PASS (all new & existing ingest tests pass, typecheck clean).

- [ ] **Step 5: Commit**

```bash
git add src/platform/format.ts src/platform/ingest.ts src/viewer/reading_position_state.ts background.ts test/support/epub_fixture.ts test/epub/format_ingest.test.ts
git commit -m "feat(epub): add format detection and multi-format ingest persistence"
```

---

### Task 2: `foliate-js` Setup, Chapter Sanitizer & Typography Config/CSS Generator

**Files:**
- Modify: `package.json` & `bun.lock` (`bun add foliate-js@1.0.1`)
- Create: `src/types/foliate.d.ts`
- Modify: `src/ui/settings/config.ts`
- Create: `src/epub/sanitize.ts`
- Create: `src/epub/theme_css.ts`
- Create: `test/epub/typography.test.ts`

**Interfaces:**
- Produces in `src/ui/settings/config.ts`:
  - `export type EpubFontFamily = "publisher" | "serif" | "sans" | "mono";`
  - `export type EpubTextAlign = "publisher" | "left" | "justify";`
  - `export type EpubFlowMode = "continuous" | "paginated-single" | "paginated-spread";`
  - `export interface EpubTypography { fontSize: number; fontFamily: EpubFontFamily; lineHeight: number; pageWidth: number; margin: number; paragraphSpacing: number; textAlign: EpubTextAlign; flow: EpubFlowMode; }`
  - `ConfigValues["epub_typography"]: EpubTypography` (default: `{ fontSize: 18, fontFamily: "publisher", lineHeight: 1.65, pageWidth: 720, margin: 48, paragraphSpacing: 0.75, textAlign: "publisher", flow: "continuous" }`)
  - `export function normalizeEpubTypography(partial: Partial<EpubTypography> | null | undefined): EpubTypography;`
- Produces in `src/epub/sanitize.ts`:
  - `export function sanitizeChapterMarkup(markup: string, mimeType?: string): string;`
  - `export function sanitizeChapterDocument(doc: Document): void;`
- Produces in `src/epub/theme_css.ts`:
  - `export function buildEpubThemeCss(typography: EpubTypography, isNightMode: boolean): string;`

- [ ] **Step 1: Install `foliate-js@1.0.1` and inspect its exported module paths**

Run: `bun add foliate-js@1.0.1`
Verify `node_modules/foliate-js/` contains `epub.js`, `epubcfi.js`, `paginator.js`, `fixed-layout.js`, `overlayer.js`, `vendor/zip.js`, and write focused TypeScript declarations in `src/types/foliate.d.ts`.

- [ ] **Step 2: Write failing tests in `test/epub/typography.test.ts`**

Test assertions:
- `normalizeEpubTypography` clamps `fontSize` to `[12, 36]`, `lineHeight` to `[1.2, 2.2]`, `pageWidth` to `[520, 1100]`, `margin` to `[16, 96]`, `paragraphSpacing` to `[0, 2.0]`, and falls back invalid enum strings to defaults (Review Focus #5).
- `buildEpubThemeCss` emits exact font-size/line-height/paragraph-spacing rules, omits `font-family` override when `fontFamily === "publisher"`, emits serif/sans/mono stacks when chosen, omits `text-align` when `"publisher"`, and in night mode emits dark surface `#1e1e20`, `#e5e5ea` text, `#8ab4f8` links, and transparent text-container background overrides while keeping `img, svg` visible (`filter: brightness(0.92)`) (Review Focus #5).
- `sanitizeChapterMarkup` removes `<script>alert(1)</script>`, `<SCRIPT SRC="...">`, mixed-case inline `OnClick="..."` / `onerror='...'` attributes, and `href="javascript:alert(1)"` / `src="javascript:..."`, while preserving valid XHTML paragraphs, `<svg viewBox="...">` paths, and `<math>` elements (Review Focus #2).

- [ ] **Step 3: Run tests to verify they fail**

Run: `bun test test/epub/typography.test.ts`
Expected: FAIL (missing modules / exports).

- [ ] **Step 4: Implement `Config` typography schema, `src/epub/sanitize.ts`, and `src/epub/theme_css.ts`**

- In `src/ui/settings/config.ts`: add `DEFAULT_EPUB_TYPOGRAPHY`, `epub_typography` schema entry (`storageKey: "hover_epub_typography"`), export `DEFAULTS.epub_typography`, and implement `normalizeEpubTypography`.
- In `src/epub/sanitize.ts`: implement both DOM-based `sanitizeChapterDocument(doc)` (removes `<script>`, `<iframe>`, `<object>`, `<embed>`, strips all `on*` attributes case-insensitively, neutralizes `javascript:` / `vbscript:` `href`/`src`/`xlink:href`) and string-based `sanitizeChapterMarkup(markup, mimeType)` (works in both browser and Bun test runtime without requiring `DOMParser`).
- In `src/epub/theme_css.ts`: implement `buildEpubThemeCss(typography, isNightMode)` returning a self-contained CSS string safe for injection into chapter `<style id="hover-epub-theme">`.

- [ ] **Step 5: Run tests and checks**

Run: `bun test test/epub/typography.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json bun.lock src/types/foliate.d.ts src/ui/settings/config.ts src/epub/sanitize.ts src/epub/theme_css.ts test/epub/typography.test.ts
git commit -m "feat(epub): add foliate-js, chapter sanitizer, and typography config/CSS"
```

---

### Task 3: Shared `ReaderDocument` / `ReaderPane` Seams & `EpubDocumentModel`

**Files:**
- Create: `src/model/reader_doc.ts`
- Create: `src/viewer/reader_pane.ts`
- Create: `src/epub/location_map.ts`
- Create: `src/epub/document.ts`
- Create: `test/epub/document.test.ts`
- Modify: `src/model/doc.ts`

**Interfaces:**
- Produces in `src/model/reader_doc.ts`:
  - `export interface ReaderOutlineItem extends OutlineItem { href?: string; spineIndex?: number; fragment?: string | null; }`
  - `export interface ReaderDocument` (shared contract: `kind`, `numPages`, `outline`, `indexingState`, `subscribe`, `unsubscribe`, `notify`, `getDocumentTitle`, `getDisplayMetadata`, `getAllAnnotations`, `hasAnnotations`, `updateAnnotation`, `deleteAnnotation`, `deleteAnnotationComment`, `close`).
- Produces in `src/viewer/reader_pane.ts`:
  - `export interface SplitPaneSeed` (PDF: `{ kind: "pdf"; scale; scrollTop; scrollLeft }`, EPUB: `{ kind: "epub"; cfi: string | null; spineIndex: number; fraction: number }`)
  - `export interface ReaderPane` (shared pane contract used by `SplitWindowManager`, `FloatingToolbar`, `NavigationTree`, `ProgressBar`, `WindowControls`).
- Produces in `src/epub/location_map.ts`:
  - `export class EpubLocationMap` with `constructor(sectionSizes: number[], charsPerLocation?: number)`, `readonly totalLocations: number`, `locationFor(spineIndex: number, fraction: number): number` (`1..totalLocations`), `progressFor(spineIndex: number, fraction: number): number` (`0..1`), `positionForLocation(location: number): { spineIndex: number; fraction: number }`, `positionForProgress(progress: number): { spineIndex: number; fraction: number }`.
- Produces in `src/epub/document.ts`:
  - `export class EpubDocumentModel implements ReaderDocument`:
    - `load(arrayBuffer: ArrayBuffer, onProgress?: (p: LoadProgress) => void, meta?: { name: string; url: string | null }): Promise<void>`
    - `readonly isFixedLayout: boolean`, `readonly spineCount: number`, `readonly locationMap: EpubLocationMap`
    - `getBook()` (returns loaded `foliate-js` EPUB instance)
    - `loadSectionHtml(spineIndex: number): Promise<{ url: string; docHtml: string }>` (loads via `foliate-js`, sanitizes scripts, tracks `blob:` URLs for cleanup)
    - `resolveHref(href: string): { spineIndex: number; anchor: (doc: Document) => Element | null } | null`
    - `resolveCfi(cfi: string): { spineIndex: number; anchor: (doc: Document) => Range | Element | null } | null`
    - `getCfiFromRange(spineIndex: number, range: Range): string`
    - `getRawBytes(): Uint8Array<ArrayBuffer>` (for Save a Copy)
    - `close(): Promise<void>` (destroys book & revokes all tracked `blob:` URLs)

- [ ] **Step 1: Write failing tests in `test/epub/document.test.ts`**

Test assertions:
- `EpubLocationMap` handles normal multi-chapter weights, zero-byte cover sections, and single-chapter books—never returning `NaN`, `< 1`, or `> totalLocations`, and round-tripping `locationFor` ↔ `positionForLocation`.
- `EpubDocumentModel.load()` parses an EPUB 3 fixture (`buildMinimalEpub({ version: 3 })`): extracts `title`, `author`, `spineCount`, nested `outline` with resolved `spineIndex` and `pageNumber` (`1..numPages`), and `getDisplayMetadata()`.
- `EpubDocumentModel.load()` parses an EPUB 2 NCX-only fixture (`buildMinimalEpub({ version: 2 })`), percent-encoded `#fragment` hrefs (`chapter%201.xhtml#sec-2`), and a TOC-less fixture without crashing (Review Focus #3).
- `isFixedLayout` is `true` when `prePaginated: true` in OPF metadata and `false` otherwise.
- `close()` revokes every `blob:` URL tracked during load/section rendering and clears internal references.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test test/epub/document.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `reader_doc.ts`, `reader_pane.ts`, `location_map.ts`, `src/epub/document.ts`, and update `src/model/doc.ts`**

- Implement `EpubLocationMap` with default `charsPerLocation = 1500` and minimum weight `1` per section.
- Implement `EpubDocumentModel` using `foliate-js/epub.js` (`EPUB`) + `foliate-js/epubcfi.js` (`CFI`) + an in-memory ZIP loader backed by `foliate-js/vendor/zip.js` (or `BlobReader`) so it works identically in browser extension pages and Bun tests!
- Ensure `src/epub/document.ts` parses XML cleanly in Bun tests as well as browsers (check `DOMParser` availability or register lightweight XML parser shim only in test helper if Bun lacks `DOMParser`).
- Add `readonly kind = "pdf" as const;` and `getDisplayMetadata()` to `PDFDocumentModel` in `src/model/doc.ts` (without changing any existing PDF behavior).

- [ ] **Step 4: Run tests and checks**

Run: `bun test test/epub/document.test.ts && bun run check:layers && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/model/reader_doc.ts src/viewer/reader_pane.ts src/model/doc.ts src/epub/location_map.ts src/epub/document.ts test/epub/document.test.ts
git commit -m "feat(epub): add ReaderDocument/ReaderPane seams and EpubDocumentModel"
```

---

### Task 4: EPUB CFI Annotation Store (IndexedDB) & Export

**Files:**
- Create: `src/epub/annotation_store.ts`
- Create: `test/epub/annotations.test.ts`
- Modify: `src/epub/document.ts`

**Interfaces:**
- Produces in `src/epub/annotation_store.ts`:
  - `export interface EpubAnnotation { id: string; type: "highlight" | "underline"; color: AnnotationColorName; cfi: string; spineIndex: number; text: string; comment: string | null; createdAt: string; updatedAt: string; }`
  - `export interface EpubAnnotationInput { type: "highlight" | "underline"; color: AnnotationColorName; cfi: string; spineIndex: number; text: string; comment?: string | null; }`
  - `export class EpubAnnotationStore` with `load(bookKey: string)`, `addAnnotation(input)`, `updateAnnotation(id, updates)`, `deleteAnnotation(id)`, `deleteAnnotationComment(id)`, `getAnnotation(id)`, `getAnnotationsForSection(spineIndex)`, `getAllAnnotations()`, `hasAnnotations()`, `exportAsMarkdown(bookTitle: string): string`, `exportAsJson(bookTitle: string): string`, `clear()`.

- [ ] **Step 1: Write failing tests in `test/epub/annotations.test.ts`**

Using `fake-indexeddb/auto`:
- CRUD lifecycle (`addAnnotation`, `updateAnnotation` color & comment, `deleteAnnotationComment`, `deleteAnnotation`) persists across fresh `EpubAnnotationStore` instances for the same `bookKey` and stays isolated from a different `bookKey`.
- Emits `DocEvent.ANNOTATION_ADDED`, `ANNOTATION_UPDATED`, `ANNOTATION_DELETED` on the parent document model.
- `exportAsMarkdown("My Book")` formats highlights, quotes, color tags, and comments cleanly; `exportAsJson("My Book")` returns valid parseable JSON with book title and annotations array.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test test/epub/annotations.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/epub/annotation_store.ts` and wire into `EpubDocumentModel`**

- Store per-book annotation arrays in IndexedDB `"hover-epub-annotations"`, object store `"books"`, keyed by `documentStorageKey(name, size, url)`.
- Wire `EpubDocumentModel` annotation methods (`addEpubAnnotation`, `updateAnnotation`, `deleteAnnotation`, `deleteAnnotationComment`, `getAllAnnotations`, `hasAnnotations`, `exportAnnotationsMarkdown`, `exportAnnotationsJson`) to `EpubAnnotationStore`, loading stored annotations during `EpubDocumentModel.load()`.

- [ ] **Step 4: Run tests and checks**

Run: `bun test test/epub/annotations.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/epub/annotation_store.ts src/epub/document.ts test/epub/annotations.test.ts
git commit -m "feat(epub): add IndexedDB CFI annotation store and Markdown/JSON export"
```

---

### Task 5: EPUB Search Index & SearchController Integration

**Files:**
- Create: `src/epub/search.ts`
- Create: `test/epub/search.test.ts`
- Modify: `src/epub/document.ts`
- Modify: `src/ui/controls/search/search_controller.ts`
- Modify: `src/ui/controls/search/search_bar.ts`

**Interfaces:**
- Produces in `src/epub/search.ts`:
  - `export interface EpubSearchMatch { id: string; spineIndex: number; pageNumber: number; query: string; matchIndexInSection: number; charOffset: number; charLength: number; snippet: string; }`
  - `export class EpubSearchIndex` with `build(sections: Array<{ spineIndex: number; text: string; pageNumber: number }>): void`, `search(query: string, range?: { fromPage?: number; toPage?: number }): EpubSearchMatch[]`.
  - `export function findTextRangeInDocument(doc: Document, query: string, matchIndexInSection: number): Range | null;` (resolves a match inside a mounted chapter iframe DOM for `Overlayer` highlighting and scroll-into-view).

- [ ] **Step 1: Write failing tests in `test/epub/search.test.ts`**

Test assertions:
- Case-insensitive multi-chapter search finds all occurrences in reading order with accurate `spineIndex`, `matchIndexInSection`, `pageNumber`, and surrounding `snippet`.
- Whitespace-normalized matching finds phrases separated by newlines/multiple spaces in XHTML source.
- Ranged search (`{ fromPage, toPage }`) restricts matches strictly to sections within the chosen chapter/location range.
- Empty or whitespace-only queries return `[]`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test test/epub/search.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/epub/search.ts`, wire `EpubDocumentModel.buildIndex()` / `search()`, and update `SearchController` + `SearchBar`**

- In `EpubDocumentModel.buildIndex()`: extract plain text per spine section (yielding between sections), populate `EpubSearchIndex`, set `indexingState = "complete"`, and emit `DocEvent.INDEX_READY`.
- In `SearchController`: branch on `this.#doc.kind === "epub"` to run `epubDoc.search(query, range)`, pass active & all matches to `epubPane.setSearchHighlights(matches, focusIndex)`, and call `epubPane.focusSearchMatch(match)` on next/prev navigation; clear via `epubPane.clearSearchHighlights()` on deactivate.
- In `SearchBar`: ensure `From`/`To` dropdowns populate cleanly from `doc.outline` for EPUBs without assuming PDF coordinates.

- [ ] **Step 4: Run tests and checks**

Run: `bun test test/epub/search.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/epub/search.ts src/epub/document.ts src/ui/controls/search/search_controller.ts src/ui/controls/search/search_bar.ts test/epub/search.test.ts
git commit -m "feat(epub): add full-book and chapter-ranged search support"
```

---

### Task 6: Iframe Bridge, Footnote Preview Popover & Hybrid Renderers

**Files:**
- Create: `src/epub/iframe_bridge.ts`
- Create: `src/ui/controls/footnote_popup.ts`
- Create: `src/epub/continuous_renderer.ts`
- Create: `src/epub/paginated_renderer.ts`
- Create: `styles/epub.css`
- Create: `test/epub/renderer_helpers.test.ts`

**Interfaces:**
- Produces in `src/epub/iframe_bridge.ts`:
  - `export function attachIframeBridge(iframe: HTMLIFrameElement, spineIndex: number, callbacks: IframeBridgeCallbacks): () => void;`
  - `export function isFootnoteLink(anchor: HTMLAnchorElement): boolean;`
- Produces in `src/ui/controls/footnote_popup.ts`:
  - `export class FootnotePopup` with `show(htmlContent: string, anchorRect: DOMRect, onGoToNote: () => void)`, `hide()`, `destroy()`.
- Produces in `src/epub/continuous_renderer.ts`:
  - `export function computeScrollCompensation(chapterBottomBefore: number, viewportFocusY: number, heightDelta: number): number;` (pure helper for anchor-preserving height settling)
  - `export function computeVisibleAnchorFallback(spineIndex: number, scrollTop: number, cardTop: number, cardHeight: number): { spineIndex: number; fraction: number };`
  - `export class ContinuousEpubRenderer` implementing `EpubFlowRenderer`: `mount(container, scroller)`, `destroy()`, `goToCfi(cfi)`, `goToPosition(spineIndex, fraction)`, `goToHref(href)`, `captureLocation(): EpubCapturedLocation`, `applyTheme(typography, isNightMode)`, `syncAnnotations()`, `setSearchMatches(matches, focusedId)`, `scrollBy(dx, dy)`, `scrollToTop()`, `scrollToBottom()`.
- Produces in `src/epub/paginated_renderer.ts`:
  - `export class PaginatedEpubRenderer` implementing `EpubFlowRenderer` (supports `spreadCount: 1 | 2` via `foliate-js/paginator.js` and `isFixedLayout` via `foliate-js/fixed-layout.js`, plus `nextPage()`, `prevPage()`, `zoomFixed(delta)`).

- [ ] **Step 1: Write failing tests in `test/epub/renderer_helpers.test.ts`**

Test assertions:
- `computeScrollCompensation`: when a chapter strictly above `viewportFocusY` grows by `+400px`, returns `+400`; when a chapter below `viewportFocusY` grows, returns `0` (prevents scroll jump).
- `computeVisibleAnchorFallback`: clamps fraction to `[0, 1]` even when `cardHeight === 0` or `scrollTop < cardTop` (Review Focus #5 — textless cover page fallback).
- `isFootnoteLink` detects `epub:type="noteref"`, `role="doc-noteref"`, and `class="footnote-ref"` while returning `false` for ordinary chapter links.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test test/epub/renderer_helpers.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `iframe_bridge.ts`, `footnote_popup.ts`, `continuous_renderer.ts`, `paginated_renderer.ts`, and `styles/epub.css`**

- `ContinuousEpubRenderer`:
  - Creates `.epub-continuous-stage` with one `.epub-chapter-card` per spine section, estimated height from `locationMap` weight (`Math.max(420, Math.round(weight * 900))`).
  - Uses `IntersectionObserver` (`root: scroller`, `rootMargin: "1500px 0px"`) to mount visible ± 2 chapters and unmount far-away chapters while locking their measured `min-height`.
  - Mounts chapter XHTML into same-origin `iframe` (`src` = sanitized blob URL), injects `<style id="hover-epub-theme">`, attaches `ResizeObserver` to auto-size iframe to `scrollHeight` and applies `computeScrollCompensation` when an above-viewport chapter resizes.
  - Attaches `foliate-js/overlayer.js` (`Overlayer`) SVG over each mounted chapter to draw highlights, underlines, and search matches, redrawing on resize/reflow.
  - Captures CFI from the first visible text `Range` inside the focused chapter; falls back to `{ cfi: null, spineIndex, fraction }` on image-only/cover chapters.
- `PaginatedEpubRenderer`:
  - Hosts `<foliate-paginator>` (or `<foliate-fxl>` for fixed-layout EPUBs) inside `.epub-paginated-card` centered over the wallpaper.
  - Sets `flow="paginated"`, `max-column-count="1" | "2"`, `max-inline-size`, `gap`, `margin` from `EpubTypography`.
  - Connects `load` (inject theme CSS + `attachIframeBridge`), `create-overlayer` (attach `Overlayer` for annotations + search), and `relocate` (emit location/progress updates).
  - Adds subtle left/right edge click zones and wheel/keyboard page-turn helpers.
- `styles/epub.css`: paper card elevation matching Hover's PDF `.page-wrapper` in both day (`#ffffff`) and night (`#1e1e20`) modes, typography popover styling, footnote popover styling, paginated spread gutter & edge-turn zones.

- [ ] **Step 4: Run tests and checks**

Run: `bun test test/epub/renderer_helpers.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/epub/iframe_bridge.ts src/ui/controls/footnote_popup.ts src/epub/continuous_renderer.ts src/epub/paginated_renderer.ts styles/epub.css test/epub/renderer_helpers.test.ts
git commit -m "feat(epub): implement continuous and paginated hybrid EPUB renderers"
```

---

### Task 7: `EpubPane`, Annotation Controller, `SplitWindowManager` & Reading Position Persistence

**Files:**
- Create: `src/epub/annotation_controller.ts`
- Create: `src/viewer/epub_pane.ts`
- Modify: `src/viewer/viewpane.ts`
- Modify: `src/viewer/window_manager.ts`
- Modify: `src/ui/controls/scroll_back_button.ts`
- Modify: `src/viewer/reading_position.ts`

**Interfaces:**
- Produces in `src/viewer/epub_pane.ts`:
  - `export class EpubPane implements ReaderPane` with `setFlowMode(flow: EpubFlowMode): Promise<void>`, `captureEpubLocation()`, `restoreEpubLocation(pos)`, `setSearchHighlights(matches, focusIndex)`, `focusSearchMatch(match)`, `clearSearchHighlights()`, `nextPage()`, `prevPage()`.
- Modifies `ScrollBackButton.show(scrollTop, page, custom?: { label?: string; onBack?: () => void })` so paginated EPUB jumps can restore a CFI instead of `scrollTop`.

- [ ] **Step 1: Implement `src/epub/annotation_controller.ts` and `src/viewer/epub_pane.ts`**

- `EpubAnnotationController`: receives text selection `{ spineIndex, range, rect }` from `iframe_bridge`, computes CFI via `doc.getCfiFromRange()`, opens Hover's existing `AnnotationToolbar.getInstance().show(...)`, saves to `doc.addEpubAnnotation(...)`, and handles clicking/hovering rendered `Overlayer` highlights to show `CommentDisplay` / `CommentInput` / delete.
- `EpubPane`:
  - Subscribes to `doc` events (`ANNOTATION_*`) and `Config.subscribe("epub_typography", ...)` + `body.night-mode` MutationObserver.
  - Manages switching between `ContinuousEpubRenderer` (`spreadMode = 0`) and `PaginatedEpubRenderer` (`spreadMode = 1 | 2`), capturing CFI before teardown and restoring it after mount.
  - Implements `zoom(delta)` by stepping `epub_typography.fontSize` (±2px clamped `12–36`, or scaling fixed-layout EPUBs), `fit()` by cycling comfortable `pageWidth` presets (`640` / `760` / `920`), and `spread()` by cycling `continuous → paginated-single → paginated-spread` and persisting `epub_typography.flow`.
  - Records `ScrollBackButton` entries before internal link / TOC jumps (passing `onBack: () => this.goToCapturedLocation(prev)` so back works in both Continuous and Paginated modes).

- [ ] **Step 2: Update `ViewerPane`, `SplitWindowManager`, `ScrollBackButton`, and `ReadingPositionPersistence`**

- `ViewerPane`: add `readonly kind = "pdf" as const`, `getProgress()`, `navigateToOutlineItem(item)`, `navigateToAnnotation(id)`, `captureSplitSeed()`, `applySplitSeed(seed)` (thin wrappers over existing methods).
- `SplitWindowManager`: type `document: ReaderDocument` and `panes: ReaderPane[]`; create `EpubPane` when `document.kind === "epub"` and `ViewerPane` when `document.kind === "pdf"`; use `captureSplitSeed()`/`applySplitSeed()` across `split()` and `unsplit()` so split screen on EPUB opens the second pane at the exact same chapter/CFI!
- `ReadingPositionPersistence`: branch on `wm.document.kind === "epub"` to capture `{ kind: "epub", cfi, spineIndex, fraction, ... }` and save/restore via `saveDocumentReadingPosition(docKey, pos)` + `saveLastReadingPosition(pos)` (keeping PDF path and legacy `LAST_READING_POSITION_KEY` fallback 100% intact).

- [ ] **Step 3: Run typecheck and all tests**

Run: `bun run typecheck && bun test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/epub/annotation_controller.ts src/viewer/epub_pane.ts src/viewer/viewpane.ts src/viewer/window_manager.ts src/ui/controls/scroll_back_button.ts src/viewer/reading_position.ts
git commit -m "feat(epub): wire EpubPane into SplitWindowManager and reading-position persistence"
```

---

### Task 8: `Aa` Typography Popover, Settings Section & Hover Chrome Integration

**Files:**
- Create: `src/ui/controls/epub_typography.ts`
- Modify: `src/ui/controls/floating_toolbar/icons.ts`
- Modify: `src/ui/controls/floating_toolbar/toolbar_dom.ts`
- Modify: `src/ui/controls/floating_toolbar/tool_actions.ts`
- Modify: `src/ui/controls/floating_toolbar/drag_controller.ts`
- Modify: `src/ui/controls/floating_toolbar/jump_popup.ts`
- Modify: `src/ui/controls/floating_toolbar/index.ts`
- Modify: `src/ui/controls/navigation_tree.ts`
- Modify: `src/ui/controls/progress_bar.ts`
- Modify: `src/ui/controls/window_controls.ts`
- Modify: `src/ui/settings/settings.ts`
- Modify: `styles/index.css`

- [ ] **Step 1: Implement `src/ui/controls/epub_typography.ts`**

- `EpubTypographyPopover`: floating glass/modal panel anchored beside the floating ball (closes on outside click or `Escape`), rendering live controls bound to `Config.get/set("epub_typography")`:
  - Flow segmented toggle (**Scroll** / **1 Page** / **2 Pages**)
  - Font size stepper (`A−` / `18px` / `A+`)
  - Font family pills (**Original** / **Serif** / **Sans** / **Mono**)
  - Line spacing slider (`1.2–2.2`), Page width slider (`520–1100px`), Margins slider (`16–96px`), Paragraph spacing slider (`0–2.0em`)
  - Text alignment toggle (**Auto** / **Left** / **Justify**)
  - **Reset defaults** button
  - When `isFixedLayout === true`, displays a compact "Fixed-layout book — use + / − to zoom" banner and disables reflowable sliders.
- Export `renderEpubTypographyControls(container: HTMLElement, opts?: { isFixedLayout?: boolean })` so both the floating popover and Settings reuse the exact same control logic (DRY).

- [ ] **Step 2: Wire FloatingToolbar, NavigationTree, ProgressBar, WindowControls & Settings**

- `FloatingToolbar` / `toolbar_dom.ts` / `tool_actions.ts` / `icons.ts`:
  - When `wm.document.kind === "epub"`: render the `Aa` icon & tooltip ("Typography — Font size, family, spacing & layout") in the `rotate` button slot, toggling `EpubTypographyPopover`; show EPUB flow tooltips on the Spread button ("Continuous Scroll", "Single Page", "Two-Page Spread") and sync its initial icon from `epub_typography.flow`; set `+`/`−` tooltips to "Larger Text" / "Smaller Text" and Fit tooltip to "Cycle Reading Width".
- `DragController`: in paginated EPUB mode (`pane.kind === "epub" && pane.spreadMode !== 0`), vertical ball drag steps `nextPage()` / `prevPage()` at a paced interval proportional to drag distance instead of raw `scrollTop` mutation.
- `JumpPopup`: show `"to Loc:"` (or `"to Page:"`) and jump via `pane.scrollToPage(n)`.
- `NavigationTree`: route section clicks through `pane.navigateToOutlineItem(item)` and annotation clicks through `pane.navigateToAnnotation(id)`, placing EPUB annotations under their matching chapter by `spineIndex` / virtual page.
- `ProgressBar`: read `activePane.getProgress()` and place top-level TOC chapter ticks using `item.pageNumber / doc.numPages`.
- `WindowControls`:
  - On EPUB, omit PDF-only `drawing` and `crop` tools from `ActionButton` (keep `search`).
  - Route `ArrowLeft`/`ArrowRight`/`h`/`l`/`PageUp`/`PageDown`/`Space` to `nextPage()`/`prevPage()` in paginated EPUB mode and smooth scroll in continuous mode; wire `⌘+`/`⌘-`/`⌘0` on EPUB to font size +2px / -2px / reset to 18px.
- `Settings`: append an **EPUB Typography** section using `renderEpubTypographyControls()`.
- `styles/index.css`: import `./epub.css`.

- [ ] **Step 3: Run typecheck and tests**

Run: `bun run typecheck && bun test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/ui/controls/epub_typography.ts src/ui/controls/floating_toolbar/ src/ui/controls/navigation_tree.ts src/ui/controls/progress_bar.ts src/ui/controls/window_controls.ts src/ui/settings/settings.ts styles/index.css
git commit -m "feat(epub): add Aa typography controls and integrate EPUB into Hover chrome"
```

---

### Task 9: Entry Points (`main.ts`, `HomeButton`, `EmptyState`, `FileMenu`, `popup`) & Drag-and-Drop

**Files:**
- Modify: `src/main.ts`
- Modify: `src/ui/controls/home_button.ts`
- Modify: `src/ui/controls/empty_state.ts`
- Modify: `src/ui/controls/file_menu.ts`
- Modify: `popup.ts`
- Modify: `popup.html`
- Modify: `styles/home_button.css`

- [ ] **Step 1: Update `src/main.ts` for format-aware document loading**

- Add EPUB status messages (`"parsing-epub": "Opening EPUB…"`, `"building-toc": "Loading chapters…"`).
- After `resolvePdfSource()`, determine `format = source.format ?? detectFormatFromBuffer(source.data, source.name) ?? "pdf"`.
- If `format === "epub"`:
  - Instantiate `EpubDocumentModel` (never calling `initPdfium()`), call `await epubModel.load(source.data, onProgress, { name: source.name, url: source.url })`.
  - Construct `SplitWindowManager`, `FileMenu`, `HomeButton`, strip `.epub` for `document.title`, call `rememberOpenedDocument({ ...source, format: "epub" })`.
  - Attach `ReadingPositionPersistence` for local files (`source.url === null`).
  - Hide loading overlay, run `await epubModel.buildIndex()`, update `document.title` from EPUB metadata title, and **skip** `initializeTrail`.
- Keep the `"pdf"` branch behavior identical to before.
- Add global drag-and-drop handler on `window` (`dragover` / `drop`) so dropping a `.pdf` or `.epub` anywhere onto the viewer opens it via `ingestFile(file)` and reloads.

- [ ] **Step 2: Update `HomeButton`, `EmptyState`, `FileMenu`, `popup.ts`, `popup.html`, and `styles/home_button.css`**

- Set file input `accept=".pdf,.epub,application/pdf,application/epub+zip"` across `HomeButton`, `EmptyState`, `FileMenu`, and `popup.html`.
- Update labels to format-neutral copy: `"Choose File…"`, `"Recent Documents"`, `"Open a PDF or EPUB"`, `"Open File"`, `"Open Local File"`.
- In `HomeButton`: display a subtle `PDF` / `EPUB` format tag next to `"Local"`/`"Link"` in each recent item's metadata line (and style in `styles/home_button.css`).
- In `FileMenu`:
  - Accept PDF or EPUB in the file input `change` handler (`isSupportedFile(file)`).
  - For EPUB:
    - `Save a Copy` (`⌘S`): downloads original `.epub` bytes; when `doc.hasAnnotations()`, shows a small save choice modal offering **Download EPUB**, **Export Highlights (Markdown)**, and **Export Highlights (JSON)**.
    - `Document Info`: renders `await doc.getDisplayMetadata()` (Title, Author, Publisher, Language, Chapters, Identifier, Description).
    - `Print` (`⌘P`): renders a clean printable view of the active chapter (or triggers `window.print()`).
    - Hide PDF-only `Cite` (Google Scholar paper citation) and `Share` (Zotero academic paper) items when `doc.kind === "epub"` (keeping `Copy Link` & `View Original` when `source.url` exists).

- [ ] **Step 3: Run typecheck and tests**

Run: `bun run typecheck && bun test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/main.ts src/ui/controls/home_button.ts src/ui/controls/empty_state.ts src/ui/controls/file_menu.ts popup.ts popup.html styles/home_button.css
git commit -m "feat(epub): wire EPUB entry points, drag-and-drop, and file menu actions"
```

---

### Task 10: Full Verification, Cross-Browser Builds & Smoke Check

**Files:**
- Modify: `README.md` (document EPUB support in the "About this fork" section)

- [ ] **Step 1: Run full repository check suite**

Run: `bun run check`
Expected: `typecheck` (all 4 tsconfigs), `check:layers` (`src/analysis/` clean), and `bun test` (all existing PDF + new EPUB tests) PASS with 0 failures.

- [ ] **Step 2: Verify Chrome and Firefox extension builds**

Run: `bun run build:chrome && bun run build:firefox`
Expected: Both `dist/chrome` and `dist/firefox` build cleanly with zero Vite/Rollup errors, valid merged `manifest.json`, and `foliate-js` bundled locally inside `dist/*/assets/`.

- [ ] **Step 3: Run a real browser smoke test via Vite dev server**

Start `bun run dev` (background), open a test `.epub` in the viewer (via `browser_tab` or temporary local EPUB fixture served in dev mode), and verify:
- Continuous scroll renders chapters on centered floating paper cards over wallpaper without scroll jumping.
- `Aa` typography popover live-updates font size, font family, line height, page width, margins, and persists across reload.
- Spread button switches Continuous → 1-Page → 2-Page Spread preserving reading position.
- Night mode cleanly themes EPUB text and cards while keeping wallpaper visible.
- TOC `NavigationTree` jumps to chapters, `SearchBar` finds & highlights text, and highlighting text saves to IndexedDB and survives reload.
- Opening a PDF still renders via PDFium with zero regressions.

- [ ] **Step 4: Update `README.md` fork summary and commit**

Document EPUB support concisely under `## About this fork` in `README.md` and commit.
