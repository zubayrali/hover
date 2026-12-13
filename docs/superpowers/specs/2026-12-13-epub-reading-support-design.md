# Full EPUB Reading Support — Design Document

**Date:** 2026-12-13  
**Repository:** Hover (New-Tab Reader Fork)  
**Status:** Approved

---

## 1. Intent & Why

Hover is a minimalist, immersive browser PDF reader adapted in this fork into a persistent new-tab reader (remembering the last opened document, reading position, night mode, wallpaper, and recent documents).

The goal of this project is to make **EPUB books first-class citizens in Hover** with the same calm, focused reading experience as PDFs—persistent new-tab resume, Home modal + recents, floating ball controller, drag-left TOC tree, split screen, search, highlights/notes, night mode, and wallpapers—while embracing what makes EPUBs superior for long-form reading: **full reflowable typography controls** (font size, font family, line spacing, page width, margins, paragraph spacing, alignment) and **switchable Continuous Scroll + Paginated (1-page / 2-page spread) reading modes**, defaulting to Continuous Scroll.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Seamless PDF + EPUB parity**: Users open `.epub` files from every entry point that opens PDFs (Home modal, Empty State, File menu, extension popup, drag & drop, and `?url=` links). EPUBs and PDFs coexist in the 5-item Recent Documents list and restore automatically in new tabs.
- **Both reading flows, continuous by default**:
  - **Continuous vertical scroll (default)**: Chapters stack vertically on centered floating paper cards over the wallpaper inside a single scroller, matching Hover's PDF look and vertical floating-ball drag scrubbing.
  - **Paginated book mode (1-page & 2-page facing spread)**: Horizontal page turns with 1- or 2-column book spreads over the wallpaper.
  - Switching modes preserves the exact reading spot via EPUB CFI.
- **Full EPUB typography controls**: Live-updating controls for font size, font family (publisher default / serif / sans / monospace), line height, page width, margins, paragraph spacing, and text alignment—accessible directly from the floating ball's `Aa` button and from Settings, persisted globally across tabs and sessions.
- **Core Hover chrome works uniformly**: Floating ball (page/location counter, vertical drag scroll, horizontal drag-left TOC tree, jump-to-location popup), `ProgressBar` with chapter tick marks, `SplitWindowManager` (two independent panes on the same EPUB), `SearchController` (full-book & chapter-ranged search), `ScrollBackButton` (back-jump after internal links/footnotes), `Night Mode`, `Wallpapers`, and keyboard/VIM navigation.
- **Persistent EPUB annotations**: Text highlights and underlines in Hover's 4 colors (`yellow`, `red`, `blue`, `green`) with editable comments, anchored via EPUB CFI in IndexedDB so they survive font-size changes, mode switches, and new tabs, surfaced in the TOC `NavigationTree`, and exportable as Markdown or JSON.
- **Inline footnote preview**: Clicking EPUB 3 `noteref` / footnote links opens a lightweight inline preview popover (with a jump-to-note action), echoing Hover's signature inline citation preview.
- **Zero PDF regressions**: All existing PDF loading, PDFium rendering, analysis pipeline, annotations, layering checks, and tests continue to pass untouched.

### Non-Goals
- Editing or mutating `.epub` ZIP files in place to embed annotations.
- Freehand ink drawing or PDF crop/region-select on reflowable EPUBs (ink coordinates do not survive reflow).
- DRM-encrypted EPUBs (Adobe ADEPT / LCP). Standard unencrypted EPUB 2 & EPUB 3 (including IDPF/Adobe obfuscated embedded fonts) are in scope.
- Other ebook formats (`mobi`, `azw3`, `fb2`, `cbz`) in this project—keeping scope focused on rock-solid EPUB support.
- Auto-intercepting arbitrary web pages with content scripts for EPUBs (most web `.epub` links trigger browser downloads rather than inline rendering; explicit `?url=` opens and local files are in scope).

### Anti-Goals (Failure Conditions)
- **Broken or jumpy continuous scroll**: Earlier chapters finishing iframe layout must never yank the reader's current scroll position.
- **Trapped keyboard shortcuts**: Clicking inside a chapter iframe must never disable `j`/`k`/`h`/`l`, arrow keys, `⌘F`, `⌘O`, or `Escape`.
- **Night mode blinding flashes or white boxes**: Publisher inline `background: #fff` or `color: #000` styles must not leave harsh light rectangles or unreadable dark-on-dark text in night mode.
- **WASM/memory leaks**: Opening an EPUB must NOT initialize PDFium WASM (`pdfium.wasm` stays completely unloaded for EPUB tabs), and closing/reloading an EPUB must revoke all created `blob:` URLs.
- **Script execution from untrusted EPUBs**: Embedded `<script>` tags, inline `on*` handlers, and `javascript:` links inside EPUB chapters must never execute.

---

## 3. Constraints

- **Extension MV3 CSP**: `manifest.json` enforces `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. All EPUB engine code must bundle cleanly via Vite (`target: "esnext"`) with zero runtime `eval` or CDN script loads.
- **Cross-browser builds**: Must build cleanly for `chrome`, `firefox`, and `safari` targets (`vite.config.js`).
- **TypeScript & repo checks**: `bun run check` (`typecheck` across base, strict, node, and test tsconfigs + `check:layers` + `bun test`) must pass cleanly.
- **Layering rule**: `src/analysis/` must remain free of `src/pdf/` imports (and will also stay independent of `src/epub/`).
- **Dependency hygiene**: Use `foliate-js@1.0.1` (MIT license, published 2025-04-21, pure ES modules) for EPUB parsing, CFI, `Overlayer`, and paginated rendering. Add minimal TypeScript declarations in `src/types/foliate.d.ts` where needed.

---

## 4. Approaches Considered

We evaluated three implementation approaches (after ruling out `epub.js` due to being unmaintained and having known layout-measurement and Chromium `srcdoc` sandboxing bugs):

| Approach | Summary | Trade-offs |
|---|---|---|
| **1. `foliate-js` parser + hybrid renderer *(Selected)*** | Use `foliate-js` for EPUB 2/3 parsing, OPF/NAV/NCX TOC, resource/font resolution, EPUB CFI, SVG `Overlayer`, and **Paginated mode** (`Paginator` / `FixedLayout`). Build a Hover-native **Continuous Scroll renderer** that lazily mounts chapters as centered floating paper cards in a single `.pane-scroll-area` scroller. | Extra layout code for the continuous chapter stack (lazy mount + height settling), in exchange for **true whole-book continuous scrolling** identical in feel to Hover's PDF viewer + battle-tested pagination and EPUB spec compliance. |
| **2. `foliate-js` end-to-end (`Paginator` for both modes)** | Delegate both scrolled and paginated modes to `foliate-js`'s `Paginator` (`flow="scrolled"` vs `flow="paginated"`). | Less custom layout code and instant mode switch, **but** `Paginator`'s scrolled mode only loads one chapter at a time rather than scrolling continuously across the whole book. |
| **3. Custom EPUB engine from scratch (`fflate` + hand-rolled parser/CFI/renderer)** | Only add a ZIP extractor and write all EPUB 2/3 parsing, TOC, asset rewriting, CFI, and both renderers ourselves. | Minimal dependencies, **but** high spec-bug risk across real-world EPUBs (NCX/NAV quirks, obfuscated fonts, relative CSS/SVG URLs, CFI edge cases, multi-column pagination). |

**Decision:** **Approach 1** was chosen because Continuous Scroll is the default mode and matching Hover's PDF reading feel is the primary user requirement, while `foliate-js` eliminates the fragile parts of EPUB parsing, CFI anchoring, and paginated spreads.

---

## 5. System Architecture & Module Design

### 5.1 Format Detection & Ingestion (`src/platform/ingest.ts`, entry points)

Introduce a `DocumentFormat = "pdf" | "epub"` discriminator:

- **Detection helper (`src/platform/format.ts`)**:
  - `detectFormatFromFile(file: File): DocumentFormat | null` — checks MIME (`application/pdf`, `application/epub+zip`) and filename extension (`.pdf`, `.epub`), falling back to sniffing magic bytes when MIME is empty/octet-stream (browsers often report `""` or `application/octet-stream` for `.epub` files!).
  - `detectFormatFromBuffer(data: ArrayBuffer, name?: string): DocumentFormat | null` — checks `%PDF-` magic header for PDF, or ZIP header (`PK\x03\x04`) + `.epub` extension / `mimetype` entry containing `application/epub+zip` for EPUB.
- **Data structures in `src/platform/ingest.ts`** (backward-compatible with existing stored IndexedDB records where `format` may be absent → defaults to `"pdf"`):
  - `PendingRecord`: `{ data: ArrayBuffer; name: string; url: string | null; format?: DocumentFormat }`
  - `RecentDocument`: `{ id: string; name: string; url: string | null; size: number; openedAt: number; hasData: boolean; format?: DocumentFormat }`
  - `ReadingPosition`: backward-compatible union:
    - PDF: `{ kind?: "pdf"; documentName; documentSize; pageIndex; fx; fy; scale; updatedAt }`
    - EPUB: `{ kind: "epub"; documentName; documentSize; cfi: string; spineIndex: number; fraction: number; updatedAt }`
  - **Per-document reading position map**: In addition to `LAST_READING_POSITION_KEY` (kept for backward compatibility with existing tests), store per-document positions under `reading-position:<docId>` so switching between books in the 5-item Recents list resumes *each* book where the user left off.
- **Entry points updated to accept PDF + EPUB**:
  - `HomeButton` (`src/ui/controls/home_button.ts`): file input `accept=".pdf,.epub,application/pdf,application/epub+zip"`, copy updated ("Choose File…", "Recent Documents"), subtle format pill/icon (`PDF` / `EPUB`) on recent items.
  - `EmptyState` (`src/ui/controls/empty_state.ts`): accepts PDF and EPUB, supports drag-and-drop onto the empty state card, copy updated ("Open a PDF or EPUB").
  - `FileMenu` (`src/ui/controls/file_menu.ts`): "Open File" (`⌘O`) accepts both formats; global drag-and-drop on the viewer window accepts both formats.
  - `popup.ts` / `popup.html`: file input accepts both `.pdf` and `.epub`, button copy updated ("Open Local File").
  - `background.ts`: `FETCH_URL_TO_PENDING` accepts both PDF and EPUB buffers (removing the PDF-only magic check when fetching an EPUB URL and preserving `.epub` filenames).
- **Startup dispatch (`src/main.ts`)**:
  - Resolves `source = await resolveDocumentSource(...)` (keeping `resolvePdfSource` exported as an alias for backward compatibility).
  - Determines `format = source.format ?? detectFormatFromBuffer(source.data, source.name) ?? "pdf"`.
  - If `"pdf"`: constructs `PDFDocumentModel` (existing path, PDFium WASM loaded, `initializeTrail` runs as before).
  - If `"epub"`: constructs `EpubDocumentModel` (PDFium WASM is **never** loaded; PDF citation trail `initializeTrail` is skipped).
  - Extension `manifest.json` `name` stays unchanged (`"Hover PDF"`) to avoid disrupting existing installations, while in-app picker copy becomes format-neutral (`"Open File"`, `"Choose File…"`, `"Recent Documents"`).
- **Reading position scope**: Local files (`source.url === null`) persist and restore reading position via `ReadingPositionPersistence` (matching existing PDF behavior and preserving `LAST_READING_POSITION_KEY` backward compatibility with existing tests, plus per-document `reading-position:<docId>` entries so switching recent local books resumes each one).

---

### 5.2 Shared Document & Pane Seams

To keep Hover's UI chrome (`SplitWindowManager`, `FloatingToolbar`, `NavigationTree`, `ProgressBar`, `WindowControls`, `SearchController`, `FileMenu`, `ReadingPositionPersistence`) clean and format-agnostic without rewriting PDF internals, introduce two lightweight interfaces:

#### `src/model/reader_doc.ts` — `ReaderDocument`
Implemented by both `PDFDocumentModel` (`kind = "pdf"`) and `EpubDocumentModel` (`kind = "epub"`):
- `readonly kind: DocumentFormat`
- `readonly numPages: number` (for PDF: page count; for EPUB: total virtual locations so ball/progress-bar/jump-popup have a stable `1..N` range)
- `readonly outline: OutlineItem[]` (for EPUB: TOC tree mapped into `OutlineItem` with `href`/`spineIndex` metadata and virtual page index)
- `readonly indexingState: "pending" | "running" | "complete"`
- `subscribe(subscriber: DocumentSubscriber)` / `unsubscribe(subscriber: DocumentSubscriber)` / `notify(event, data)`
- `getDocumentTitle(): Promise<string | null>`
- `getDisplayMetadata(): Promise<Record<string, string>>` (used by FileMenu "Document Info" for both formats)
- `getAllAnnotations()` / `hasAnnotations()` / `updateAnnotation()` / `deleteAnnotation()` / `deleteAnnotationComment()`
- `close(): Promise<void>`

#### `src/viewer/reader_pane.ts` — `ReaderPane`
Implemented by both `ViewerPane` (PDF) and `EpubPane` (EPUB):
- `readonly kind: DocumentFormat`
- `readonly id: string`, `readonly paneEl: HTMLElement`, `readonly scroller: HTMLElement`, `readonly controls: PaneControls`, `readonly scrollBack: ScrollBackButton`
- `scale: number`, `rotation: number`, `spreadMode: SpreadMode`, `handMode: boolean`
- `initialize(initialState?): Promise<void>` / `destroy(): void`
- `getCurrentPage(): number` (1-based page for PDF; 1-based virtual location or paginated page for EPUB)
- `getProgress(): number` (`0..1` normalized book progress for `ProgressBar`)
- `scrollToTop()` / `scrollToBottom()` / `scrollToPage(pageNumber: number)` / `scrollToRelative(delta: number)` / `scrollBy(dx: number, dy: number)`
- `navigateToOutlineItem(item: OutlineItem): void`
- `navigateToAnnotation(annotationId: string): void`
- `zoom(delta: number)` (on PDF: zoom scale; on EPUB: step font size)
- `fit(mode?, target?): number` (on PDF: fit width/height; on EPUB: cycle comfortable width presets)
- `spread(): SpreadMode` (on PDF: single/odd/even spread; on EPUB: cycles Continuous Scroll `0` → Paginated 1-Page `1` → Paginated 2-Page Spread `2`)
- `rotate()` / `resetRotation()` (no-op on EPUB; toolbar replaces Rotate slot with `Aa` Typography button)
- `setHandMode(on: boolean)`
- `refreshAllPages(): Promise<void> | void`
- `captureSplitSeed()` / `applySplitSeed(seed)` (so `SplitWindowManager.split()` and `unsplit()` restore the secondary pane at the exact same CFI / scroll position!)

---

### 5.3 EPUB Document Model (`src/epub/document.ts`)

Built on `foliate-js`'s `EPUB` parser (`foliate-js/epub.js`), `epubcfi` (`foliate-js/epubcfi.js`), and ZIP reader:

1. **Loading (`load(arrayBuffer, onProgress)`)**:
   - Opens the ZIP archive from `ArrayBuffer` (in-memory random-access reader implementing `foliate-js`'s loader interface, plus `Blob`/`File` wrapping).
   - Parses `META-INF/container.xml`, OPF package (EPUB 2 & 3), spine, manifest, metadata (`title`, `creator`, `publisher`, `language`, `identifier`, `description`, `pubdate`), and TOC (EPUB 3 NAV document with EPUB 2 NCX fallback).
   - Handles IDPF and Adobe font deobfuscation via `foliate-js` (`crypto.subtle.digest('SHA-1', ...)`).
   - Computes **book-wide character-weighted location map** (`SectionProgress` / `LocationMap`): assigns each spine section a byte/character weight (`~1500` chars per virtual page, minimum `1` location per non-empty section, total locations `N >= spine.length`). This gives every position `(spineIndex, sectionFraction)` a smooth, deterministic `0..1` progress and `1..N` location number that **does not jump wildly when font size changes**.
   - Builds the `OutlineItem[]` tree from the EPUB TOC, resolving each TOC `href` to `{ spineIndex, fragment, virtualPage }` so `NavigationTree`, `ProgressBar` chapter ticks, and `SearchBar` range dropdowns work immediately.
   - Loads persisted annotations from `EpubAnnotationStore` (IndexedDB).
2. **Background Indexing (`buildIndex()`)**:
   - Parses plain text per spine section off the critical first-paint path (yielding across sections via microtask/rAF chunks so UI never janks) into an `EpubSearchIndex`.
   - Emits `DocEvent.INDEX_READY`.
3. **Chapter HTML Sanitization & Asset Resolution**:
   - Uses `foliate-js`'s `section.load()` to resolve relative images, CSS stylesheets, SVG, and fonts into `blob:` URLs, tracking every created `blob:` URL for deterministic cleanup on `close()`.
   - Defense-in-depth sanitizer hook strips `<script>` elements, `on*` event handler attributes, and `javascript:` `href`/`src` attributes before injecting chapter documents into iframes.
4. **CFI Helpers**:
   - `getCfiFromRange(spineIndex: number, range: Range): string`
   - `resolveCfi(cfi: string): { spineIndex: number; anchor: (doc: Document) => Range | Element | null } | null`
   - `resolveHref(href: string): { spineIndex: number; anchor: (doc: Document) => Element | null } | null`
5. **Cleanup (`close()`)**:
   - Calls `book.destroy()` and revokes all tracked `blob:` URLs.

---

### 5.4 Hybrid EPUB Renderer (`src/viewer/epub_pane.ts`)

`EpubPane` owns `.pane-scroll-area` (the scroller) and delegates rendering to one of two interchangeable renderers based on the active flow mode:

```
EpubPane (implements ReaderPane)
 ├── ContinuousEpubRenderer   (flow = "continuous", spreadMode = 0, DEFAULT)
 └── PaginatedEpubRenderer    (flow = "paginated-single" | "paginated-spread", spreadMode = 1 | 2)
```

Both renderers share:
- **`src/epub/theme_css.ts`**: Generates the injected chapter stylesheet from `Config.get("epub_typography")` + current night mode (`body.night-mode`), covering font size, font family (with clean `@font-face` preservation when `"publisher"` is selected), line height, paragraph spacing, text alignment, image max-width/height guards (`max-width: 100%; height: auto`), table overflow protection, and night-mode color overrides (`color: #e5e5ea !important; background: transparent !important;` on text containers while preserving image/SVG legibility).
- **`src/epub/iframe_bridge.ts`**: Attached to every loaded chapter iframe `Document`:
  - Forwards keyboard events (`keydown`) to the host `document` (except when typing in an input) so VIM (`j`/`k`/`h`/`l`/`g`/`G`), arrow keys, `Space`, `⌘F`, `⌘O`, `⌘+`/`⌘-`/`⌘0`, and `Escape` always work.
  - Handles text selection (`mouseup` / `selectionchange`), converting iframe client rects into host viewport coordinates to summon Hover's existing `AnnotationToolbar`!
  - Intercepts link clicks (`<a>`):
    - EPUB 3 footnotes (`epub:type="noteref"` or `role="doc-noteref"` or heuristically matching footnote anchors): opens the inline **Footnote Preview Popover** (`src/ui/controls/footnote_popup.ts`), with a "Go to note" button.
    - Internal EPUB links: pushes current location to `ScrollBackButton`, resolves via `doc.resolveHref()`, and navigates smoothly.
    - External `http:` / `https:` / `mailto:` links: opens in a new tab (`window.open(url, "_blank", "noopener,noreferrer")`).
  - Handles image double-click / click-to-zoom using Hover's existing `ImageModal` if desired (left to builder).

#### Mode 0: `ContinuousEpubRenderer` (`src/epub/continuous_renderer.ts`) — Default
- Renders a vertical `.epub-continuous-stage` inside `.pane-scroll-area` containing one `.epub-chapter-card` wrapper per spine item (centered horizontally, `max-width: var(--epub-page-width)`, paper background, subtle Hover page shadow over the wallpaper, vertical gap between chapters).
- **Lazy mounting & memory budget**:
  - Initially each `.epub-chapter-card` has an estimated height proportional to its spine character weight (clamped to sensible min/max bounds).
  - An `IntersectionObserver` with generous vertical `rootMargin` (e.g., `1500px 0px`) mounts chapter iframes within the visible window ± 2 chapters and unmounts far-away chapters while locking their measured pixel height on the wrapper so total scroll height stays stable.
- **Anchor-preserving height settling (Critical Anti-Goal Guard)**:
  - Each mounted chapter iframe is sized to its full scrollHeight (`overflow: hidden` inside the iframe; the outer `.pane-scroll-area` is the sole vertical scroller) via `ResizeObserver` on the iframe's `documentElement`.
  - Whenever a chapter **above** the current viewport focus changes height (due to lazy load, image decode, or font-size change), the renderer computes `delta = newHeight - oldHeight` and adjusts `scroller.scrollTop += delta` synchronously in the same frame so the reader's visible text does not jump by a single pixel!
  - On typography changes (font size, font family, line height, width, margins), captures the current visible CFI before applying CSS and re-anchors to that exact CFI after reflow settles.
- **Annotations & Search Highlights**:
  - Each mounted chapter hosts an `Overlayer` SVG layer (`foliate-js/overlayer.js`) positioned over the iframe content, rendering persistent highlights/underlines and active search match highlights, redrawn automatically on resize/reflow.
- **Progress & Location Tracking**:
  - On scroll (rAF-throttled), identifies the chapter at viewport center and computes the exact fraction through that chapter (and current visible `Range` → CFI when saving position or switching modes), mapping smoothly to `1..totalLocations` for the floating ball and `0..1` for `ProgressBar`.

#### Modes 1 & 2: `PaginatedEpubRenderer` (`src/epub/paginated_renderer.ts`)
- Hosts `foliate-js`'s `Paginator` (or `FixedLayout` if the EPUB declares `rendition:layout = pre-paginated`) inside a centered `.epub-paginated-card` stage over the wallpaper.
- Configures `flow="paginated"`, `max-column-count="1"` (Single Page) or `max-column-count="2"` (Two-Page Facing Spread), `max-inline-size` / `gap` / `margin` from `epub_typography`.
- Supports left/right edge click zones (subtle hover arrows), `←`/`→` and `h`/`l` page turns, `Space` / `Shift+Space`, `PageUp` / `PageDown`, and debounced horizontal/vertical wheel page turns.
- Connects `foliate-js`'s `create-overlayer` event to attach `Overlayer` for persistent highlights/underlines and search match highlights.
- Maps `relocate` events to `1..totalLocations` (floating ball), `0..1` (`ProgressBar`), and CFI persistence.

#### Fixed-Layout EPUBs & `ScrollBackButton`
- **Fixed-layout (`pre-paginated`) EPUBs**: If an EPUB declares `rendition:layout = pre-paginated`, `EpubPane` automatically uses `foliate-js`'s `FixedLayout` renderer regardless of the default `continuous` flow preference; reflowable typography controls (font size, line height, margins) show a subtle "Fixed-layout book" notice while `+`/`−` zoom scales the fixed page cleanly.
- **`ScrollBackButton` in both modes**: In Continuous mode, `ScrollBackButton` works over `.pane-scroll-area` just like PDF; in Paginated mode, `EpubPane` pushes the pre-jump CFI onto a lightweight back-location callback wired to `ScrollBackButton` so clicking back after a TOC jump or internal link returns to the exact prior page/CFI.

#### Switching Modes
- Clicking the floating ball's Spread button cycles `0 (Continuous)` → `1 (Paginated 1-Page)` → `2 (Paginated 2-Page Spread)` → `0`, persisting `epub_typography.flow` in `Config`.
- Step-by-step on switch:
  1. Capture current CFI (with fallback to `{ spineIndex, fraction }`).
  2. Tear down active renderer cleanly.
  3. Mount target renderer and jump to captured CFI.
  4. Re-sync `PaneControls`, `FloatingToolbar` icon/tooltip, `ProgressBar`, and any active `SearchController` highlights.

---

### 5.5 Typography Controls (`src/ui/controls/epub_typography.ts` + `Config`)

Add `epub_typography` to `ConfigValues` in `src/ui/settings/config.ts`:

```ts
export type EpubFontFamily = "publisher" | "serif" | "sans" | "mono";
export type EpubTextAlign = "publisher" | "left" | "justify";
export type EpubFlowMode = "continuous" | "paginated-single" | "paginated-spread";

export interface EpubTypography {
  fontSize: number;         // px, default 18, range 12–36
  fontFamily: EpubFontFamily; // default "publisher"
  lineHeight: number;       // default 1.65, range 1.2–2.2
  pageWidth: number;        // px, default 720, range 520–1100
  margin: number;           // px, default 48, range 16–96
  paragraphSpacing: number; // em, default 0.75, range 0–2.0
  textAlign: EpubTextAlign; // default "publisher"
  flow: EpubFlowMode;       // default "continuous"
}
```

- **Quick Popover (`Aa` button on the floating ball)**:
  - On EPUB documents, the floating ball's `rotate` slot renders an `Aa` typography button.
  - Clicking `Aa` opens a compact floating popover anchored next to the ball (styled to match Hover's glass/modal language + night mode) with:
    - Flow segmented toggle: **Scroll** / **1 Page** / **2 Pages**
    - Font size stepper (`A−` / `18px` / `A+`)
    - Font family pills: **Original** / **Serif** / **Sans** / **Mono**
    - Line spacing slider (`1.2–2.2`)
    - Page width slider (`520–1100px`)
    - Margins slider (`16–96px`)
    - Paragraph spacing slider (`0–2.0em`)
    - Alignment toggle: **Auto** / **Left** / **Justify**
    - **Reset defaults** button
  - All changes call `Config.set("epub_typography", next)` — `EpubPane` subscribes via `Config.subscribe("epub_typography", ...)` so both panes in split view update live and anchor their reading position!
- **Settings Modal (`src/ui/settings/settings.ts`)**:
  - Adds an **EPUB Typography** section (same controls, bound to `Config`) so users can also tweak defaults from Settings.

---

### 5.6 Annotations, TOC Tree, Search, and File Menu Parity

#### EPUB Annotations (`src/epub/annotation_store.ts`)
- Stored in IndexedDB database `"hover-epub-annotations"`, store `"books"`, keyed by book fingerprint (`file:<name>:<size>` or `url:<url>`).
- Record shape:
  ```ts
  export interface EpubAnnotation {
    id: string;
    type: "highlight" | "underline";
    color: AnnotationColorName; // "yellow" | "red" | "blue" | "green"
    cfi: string;
    spineIndex: number;
    text: string;
    comment: string | null;
    createdAt: string;
    updatedAt: string;
  }
  ```
- Reuses Hover's existing `AnnotationToolbar`, `CommentInput`, and `CommentDisplay` UI components directly so the highlight interaction feels identical to PDFs.
- Clicking or hovering a highlight in an `Overlayer` opens `CommentDisplay` / edit / delete controls.
- Emits `DocEvent.ANNOTATION_ADDED / UPDATED / DELETED` so `NavigationTree` updates chapter annotation dots and child nodes in real time, and clicking an annotation in `NavigationTree` navigates straight to its CFI.

#### Search (`src/epub/search.ts` + `SearchController`)
- `SearchController` detects `doc.kind === "epub"` and runs against `EpubDocumentModel.search(query, { fromSection, toSection })`.
- `SearchBar` works identically: `⌘F` / `/` opens it, `From` / `To` range dropdowns list the EPUB's TOC chapters (mapped to location/chapter range), `Enter` / `Shift+Enter` steps matches, and `Escape` clears highlights.
- Matches highlight inside the chapter's `Overlayer` (distinct fill for focused match vs other matches) and scroll/turn smoothly to the focused match's CFI/Range.

#### Navigation Tree (`NavigationTree`) & Progress Bar (`ProgressBar`)
- `NavigationTree` populates from `doc.outline` (EPUB's full nested TOC) and attaches EPUB annotations to their corresponding chapters using `spineIndex` / virtual page.
- Clicking a TOC node calls `pane.navigateToOutlineItem(item)` (which resolves the chapter + `#fragment` anchor and records a `ScrollBackButton` entry).
- `ProgressBar` places chapter tick marks using each top-level TOC item's normalized book position (`0..1`) and tracks `pane.getProgress()`.

#### Floating Toolbar & Action Button Adaptations for EPUB
- **Floating ball top half**:
  - `Spread` → cycles Continuous / 1-Page / 2-Page Spread (with dedicated icons & tooltips).
  - `Split Screen` → splits/unsplits two independent `EpubPane` instances on the same book.
  - `Rotate` slot → replaced on EPUB with `Aa` **Typography** popover trigger.
- **Floating ball bottom half**:
  - `Fit` → cycles comfortable reading width presets (`640px` / `760px` / `920px`).
  - `+` / `−` → increases / decreases `epub_typography.fontSize` by `2px`.
- **Floating ball drag**:
  - Vertical drag: smooth curved-velocity vertical scroll in Continuous mode; paced page stepping in Paginated mode.
  - Horizontal drag left: opens `NavigationTree` (TOC + highlights).
  - Double-click: opens `JumpPopup` ("Jump to location `1..N`" or percentage).
- **Action Button (bottom-right)**:
  - On EPUB, shows **Search** (and hides PDF-only **Drawing** and **Crop** tools).
- **File Menu**:
  - `Open File` (`⌘O`): opens PDF or EPUB.
  - `Save a Copy` (`⌘S`): downloads the original `.epub` bytes; when annotations exist, also offers **Export Highlights** (Markdown / JSON).
  - `Print` (`⌘P`): prints current chapter/book cleanly.
  - `Document Info`: displays EPUB metadata (Title, Author, Publisher, Language, Chapters, File Size, Description).
  - `Cite` / `Share` / `View Original`: enabled when applicable (e.g., `View Original` / `Copy Link` for URL-opened EPUBs; `Cite` hidden or simplified when not an academic PDF).

---

### 5.7 Security & Lifecycle

1. **Defense-in-depth HTML sanitization**: Strip `<script>`, `<noscript>` script-fallback abuses, `on*` inline attributes, and `javascript:` URLs in chapter DOMs before mounting, complementing MV3's `script-src 'self'` CSP.
2. **Zero PDFium overhead on EPUB**: `src/main.ts` dynamically or conditionally routes to `EpubDocumentModel` without ever calling `initPdfium()`.
3. **Resource cleanup**: All `blob:` URLs allocated for EPUB chapters/images/fonts/CSS are revoked in `EpubDocumentModel.close()`, and all iframe listeners / `ResizeObserver` / `IntersectionObserver` instances are disconnected in `EpubPane.destroy()`.

---

## 6. Verification & Test Strategy

1. **Automated unit & integration tests (`bun test`)**:
   - Build a tiny helper (`test/support/epub_fixture.ts`) that creates valid minimal EPUB 2 (NCX) and EPUB 3 (NAV + footnotes + multi-chapter + inline script test) ZIP buffers in memory—zero external binary bloat or copyright issues.
   - `test/epub/format_ingest.test.ts`: Format detection (MIME, extension, magic bytes), mixed PDF+EPUB Recents persistence, restoring last EPUB in new tab, per-book CFI reading position persistence, backward compatibility with legacy PDF records.
   - `test/epub/document.test.ts`: Metadata, spine, EPUB 2 NCX & EPUB 3 NAV TOC mapping, virtual location map, href/CFI resolution, script sanitization, blob URL cleanup.
   - `test/epub/typography.test.ts`: `epub_typography` config defaults/clamping/persistence, generated CSS for day & night mode, font family stacks.
   - `test/epub/annotations.test.ts`: IndexedDB annotation CRUD (`fake-indexeddb`), CFI anchoring, Markdown/JSON export.
   - `test/epub/search.test.ts`: Full-book search, case-insensitivity, chapter-ranged search.
2. **Full repo check & builds**:
   - `bun run check` (`typecheck`, `check:layers`, all PDF + EPUB tests).
   - `bun run build:chrome` and `bun run build:firefox` (verify clean Vite bundle and manifest emission).
3. **Interactive verification**:
   - Load `dist/chrome` (or Vite dev server with an `.epub` file) and verify: new-tab persistence, continuous scroll across multi-chapter book without scroll jump, switch to 1-page and 2-page paginated spreads preserving CFI, live typography adjustments, night mode + wallpaper, TOC tree + annotations, search with range, split screen, footnote preview, and opening a PDF right afterward to confirm zero regressions.

---

## 7. What's Left to the Builder

- Exact SVG icon paths for the `Aa` button, EPUB recent badge, and Continuous / 1-Page / 2-Page spread indicators (matching Hover's existing stroke style).
- Tuning exact constants: virtual location character budget (target ~1,500 chars), continuous chapter preload `rootMargin` (target ~1,500px / ±2 chapters), paginated vertical ball-drag step interval, and footnote popover max dimensions.
- Whether `src/epub/` imports `foliate-js` directly via npm package imports (`foliate-js/epub.js`, `foliate-js/paginator.js`, etc.) or needs a small Vite alias/shim for any internal relative imports inside `foliate-js@1.0.1` (verify during setup).
- Whether clicking an image inside an EPUB chapter opens Hover's existing `ImageModal` (nice-to-have if trivial to hook up).
