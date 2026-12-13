# Home Page, Persistent Library & Reading History — Design Document

**Date:** 2026-12-13  
**Repository:** Hover (New-Tab Reader Fork)  
**Status:** Approved

---

## 1. Intent & Why

Opening a new browser tab (`⌘T`) is the exact moment people reflexively type `x.com` or `youtube.com`. This fork already overrides the browser's new-tab page, but today it only jumps straight into the single last file—and its bottom-left Home button only pops open a tiny 5-item modal with no covers, no progress, and no lasting library.

This project adds a dedicated **Home / Library / History page** built to make reading the calmest, most inviting default action on every new tab:
- Shows a prominent **Continue Reading** card right where your eyes land.
- Displays your full **Library** of added PDFs and EPUBs (no 5-item cap) with covers and reading progress.
- Tracks your chronological **Reading History** (both local books and URL-opened papers).
- Offers an **optional, quiet reading-momentum strip** (minutes read today, daily streak, books in progress) that users can toggle off anytime in Settings.
- Lets users choose in Settings whether new tabs land on the **Home Page** (default) or **Resume Last Document** immediately.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Dedicated full-screen Home view**: Replaces the 5-item Home modal as the main Home surface (`?home=1`, and the default new-tab page when `newtab_behavior === "home"`).
- **User-configurable new-tab behavior**: Settings toggle `New Tab Behavior` (`"home"` [default] vs `"resume"`).
- **User-configurable reading momentum**: Quiet local stats strip (Today's reading minutes, current daily streak, in-progress count), controlled by a Settings preference (`home_show_reading_stats`, default `true`, never forced).
- **Uncapped persistent Library**: Local PDFs and EPUBs added via "+ Add Books", drag-and-drop, or opened in Hover stay in `hover-library` IndexedDB until explicitly removed. Supports adding multiple files at once straight to the shelf without forcing immediate open.
- **Chronological Reading History**: Dedicated **History** tab on Home listing previously opened documents (local books and URL papers alike) with last-opened timestamps, format badges, and one-click reopen or removal.
- **Covers & live progress**: Automatically stores compact cover thumbnails (EPUB cover art via `book.getCover()`; PDF page-1 thumbnail downscaled from canvas) with clean editorial typographic fallback covers when absent, plus live progress `%` per book.
- **Hover aesthetic & instant startup**: Sits cleanly over the user's wallpaper with translucent surfaces, full Night Mode support, direct Night Mode + Settings buttons in the Home header, and **zero** PDFium WASM or `foliate-js` loading while on Home.
- **Seamless migration**: Existing `recent-documents` and stored bytes in `hover-pending-pdf` migrate automatically on first load so previously opened books appear in Library & History without re-uploading.

### Non-Goals
- Cloud sync, user accounts, or external metadata scraping (OpenLibrary / Goodreads APIs).
- Website blocking or redirecting away from X/Twitter/YouTube.
- Complex bookshelf taxonomies (custom folders, tags, smart collections) in this first release—keep the Home page fast and frictionless.

### Anti-Goals (Failure Conditions)
- **Slow new-tab paint**: Home must never load `pdfium.wasm`, initialize PDFium, or read multi-MB book `ArrayBuffer`s just to draw the shelf.
- **Noisy or gamified clutter**: No badges, confetti, leaderboards, or guilt-tripping copy—everything must match Hover's calm, minimalist reading aesthetic and remain opt-out.
- **Fake reading stats**: Leaving a Hover tab open in the background or idle overnight must never inflate reading minutes or streaks.
- **Breaking existing reader flows**: Intercepted web PDFs (`?url=...`), extension popup file picking, drag-and-drop into an open book, and all 185 existing tests must continue to pass cleanly.

---

## 3. Constraints

- **Single `index.html` entrypoint**: No new manifest permissions or extra HTML entrypoints; Home and Reader share `index.html` cleanly with zero redirect flash.
- **MV3 CSP & offline-first**: All storage, thumbnails, and reading stats stay 100% local in IndexedDB / `chrome.storage.local` / `localStorage`.
- **Repo verification**: `bun run check` (`typecheck` across all 4 tsconfigs + `check:layers` + `bun test`) and `bun run build:chrome && bun run build:firefox` must pass with zero regressions.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs |
|---|---|---|
| **1. Unified `index.html` Home view + dedicated `hover-library` IndexedDB *(Selected)*** | Mount `HomePage` inside `index.html` when `newtab_behavior === "home"` or `?home=1` without loading PDF/EPUB engines; store library `metadata`, `files`, `history`, and `reading_stats` in separate IndexedDB object stores (`hover-library`) with automatic migration from `recent-documents`. | Slight storage-layer setup (separate metadata vs blob stores + one-time migration), in exchange for **instant new-tab rendering** (reading KB of metadata, not MB of blobs) and an uncapped Library. |
| **2. Extend `hover-pending-pdf` single key-value store** | Remove the 5-item cap and store covers, library entries, history, and stats in the existing flat IDB store. | Less initial code, **but** mixes multi-MB book binaries, metadata queries, history logs, and daily stats into one unstructured store. |
| **3. Separate `home.html` new-tab entrypoint** | Add a second HTML Vite bundle for `chrome_url_overrides.newtab`. | Separate HTML file, **but** duplicates wallpaper/night-mode/Settings bootstrapping and causes a visible redirect flash when `newtab_behavior === "resume"`. |

**Decision:** **Approach 1** keeps new-tab rendering instant, avoids redirect flashes when switching `newtab_behavior`, and scales cleanly to large personal libraries.

---

## 5. UX & Visual Layout

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  Hover                     [ Library | History ]     [+ Add Books] [☾] [⚙]  │
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│   (Optional, toggleable in Settings)                                         │
│   Today: 18 min   ·   4-day streak   ·   3 in progress                       │
│                                                                              │
│   CONTINUE READING                                                           │
│  ┌────────┐  Deep Work                                                       │
│  │        │  Cal Newport  ·  EPUB                                            │
│  │ Cover  │  ████████████░░░░░░░░  62%  ·  Last read 2 hours ago             │
│  │        │                                       [ Continue Reading → ]     │
│  └────────┘                                                                  │
│                                                                              │
│   LIBRARY               [ All | In Progress | EPUB | PDF ]   [ Search... ]   │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────────┐   │
│  │  Cover   │  │  Cover   │  │  Cover   │  │  Cover   │  │  + Drop or   │   │
│  │          │  │          │  │          │  │          │  │   Add PDF /  │   │
│  │ Title    │  │ Title    │  │ Title    │  │ Title    │  │    EPUB      │   │
│  │ ████ 41% │  │ ██░░ 18% │  │ ░░░░  0% │  │ ████ 88% │  │              │   │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘  └──────────────┘   │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Over your wallpaper**: Centered max-width (`1060px`) container floating cleanly over `#background` (Hover's wallpaper layer), using translucent glass/paper surfaces in both Day and Night modes.
- **Continue Reading hero card**: Shown whenever at least one document has been opened (local or URL). One click resumes it at its exact saved PDF anchor or EPUB CFI.
- **Library tab**: Responsive book-card grid (`auto-fill, minmax(170px, 1fr)`), filter pills (`All`, `In Progress`, `EPUB`, `PDF`), instant client-side title/author search, hover actions to remove a book from Library (with confirmation-free quick remove or undo toast? Clean remove button with `×` + toast `"Removed from library"`), and a subtle dropzone / "+ Add Books" button accepting multi-file `.pdf`/`.epub` selection or drag-and-drop.
- **History tab**: Clean chronological list of opened documents (local + URL links), grouped by recency (Today / Yesterday / Earlier) showing title, format badge, Local vs Link, progress `%`, relative time, reopen on click, and per-entry remove + "Clear history" button (clearing history never deletes books from your Library!).
- **Empty Library state**: When the user has no books yet, replaces the hero + grid with a calm invitation card ("Start your reading shelf — drop PDFs or EPUBs here, or choose files").
- **Reader → Home navigation**: Clicking the bottom-left `HomeButton` while reading navigates straight to `window.location.pathname + "?home=1"`.

---

## 6. Architecture & Module Design

### 6.1 Preferences (`src/ui/settings/config.ts`)

Add two new keys to `ConfigValues`:
- `newtab_behavior`: `"home" | "resume"` (default `"home"`, storageKey `"hover_newtab_behavior"`)
- `home_show_reading_stats`: `boolean` (default `true`, storageKey `"hover_home_show_reading_stats"`)

Add a **Home & New Tab** section in `Settings` (`src/ui/settings/settings.ts`) with:
- **New Tab Opens**: segmented / select (`Home Page` | `Last Read Document`)
- **Show Reading Momentum**: toggle switch (`Show daily reading time and streak on the Home page`)

Make `Settings`'s `wm` parameter optional (`wm: SplitWindowManager | null`) with optional chaining on the 6 `this.wm?.` call sites so Settings opens cleanly directly from `HomePage` when no document is loaded!

### 6.2 Dedicated Library & Stats Store (`src/platform/library_store.ts`)

IndexedDB database `"hover-library"` (version 1) with four object stores:

1. **`metadata`** (keyPath: `"id"`):
   ```ts
   export interface LibraryItem {
     id: string;                 // documentStorageKey(name, size, url)
     name: string;               // original filename
     title: string;              // parsed document title or stripped filename
     author: string | null;
     format: DocumentFormat;     // "pdf" | "epub"
     url: string | null;         // null for local files
     size: number;
     addedAt: number;
     lastOpenedAt: number | null;
     coverDataUrl: string | null; // compact WebP/JPEG data URL (~240x340)
     progress: number;           // 0..1
     progressLabel: string | null; // e.g. "Page 14 of 42" or "Chapter 3"
     hasLocalData: boolean;
     inLibrary: boolean;
   }
   ```
2. **`files`** (out-of-line key = `id`): raw `ArrayBuffer` bytes, read ONLY when opening a local book.
3. **`history`** (keyPath: `"id"`):
   ```ts
   export interface HistoryEntry {
     id: string;                 // document id (deduped per doc, sorted by openedAt desc)
     name: string;
     title: string;
     author: string | null;
     format: DocumentFormat;
     url: string | null;
     size: number;
     openedAt: number;
     openCount: number;
     progress: number;
     coverDataUrl: string | null;
     hasLocalData: boolean;
   }
   ```
   Capped at 100 most recent entries. Removing from history does NOT remove from `metadata` / `files` if `inLibrary === true`.
4. **`reading_stats`** (keyPath: `"date"`):
   ```ts
   export interface DailyReadingStat {
     date: string;               // local YYYY-MM-DD
     activeSeconds: number;
     documentIds: string[];
   }
   ```

Key exported functions in `src/platform/library_store.ts`:
- `addFileToLibrary(file: File, opts?: { openImmediately?: boolean }): Promise<LibraryItem>` — validates PDF/EPUB via `detectFormatFromFile`, extracts quick metadata (and EPUB cover art if EPUB!), stores bytes in `files` + entry in `metadata` (`inLibrary: true`).
- `recordDocumentOpened(record: PendingRecord, meta?: { title?: string | null; author?: string | null; coverDataUrl?: string | null }): Promise<LibraryItem>` — upserts into `metadata` (marking local files `inLibrary: true` and storing bytes if not already stored) AND upserts into `history` (`openedAt = Date.now()`, `openCount++`).
- `updateLibraryDocumentMeta(id: string, patch: Partial<Pick<LibraryItem, "title" | "author" | "coverDataUrl" | "progress" | "progressLabel">>): Promise<void>` — also keeps matching `history` entry's `title`/`coverDataUrl`/`progress` in sync.
- `listLibraryItems(): Promise<LibraryItem[]>` — returns items with `inLibrary === true`, sorted by `lastOpenedAt ?? addedAt` descending.
- `listHistoryEntries(): Promise<HistoryEntry[]>` — returns history sorted by `openedAt` descending.
- `getContinueReadingItem(): Promise<LibraryItem | HistoryEntry | null>` — returns the most recently opened item (preferring items with `lastOpenedAt !== null` / latest `history` entry).
- `openLibraryDocument(id: string): Promise<{ kind: "local" } | { kind: "url"; url: string }>` — for local items, reads `files.get(id)`, parks it via `parkInPage()` + updates `LAST_OPENED_KEY` (and `rememberOpenedDocument` so `newtab_behavior === "resume"` always finds the last opened book regardless of library size); for URL items, returns `{ kind: "url", url }`.
- `removeFromLibrary(id: string): Promise<void>` — removes item from `metadata` and deletes its blob from `files` (and marks any matching `history` entry `hasLocalData = false`).
- `removeHistoryEntry(id: string): Promise<void>` / `clearHistory(): Promise<void>`.
- `addActiveReadingSeconds(dateKey: string, seconds: number, docId: string): Promise<void>`.
- `getReadingSummary(todayKey?: string): Promise<ReadingSummary>` — pure helper `computeReadingSummary(stats, todayKey, inProgressCount)` returning `{ todayMinutes: number; streakDays: number; inProgressCount: number }`.
- `migrateLegacyRecentsIfNeeded(): Promise<void>` — runs once per DB (checked via a flag or empty-check): reads `listRecentDocuments()` from `hover-pending-pdf` and imports each entry (and its stored `recent-document:<id>` bytes if present) into `hover-library` so existing users lose nothing!

### 6.3 Cover Thumbnail Capture (`src/platform/covers.ts`)

- **EPUB cover**: Uses `foliate-js`'s `book.getCover?.()` (`Promise<Blob | null>`), downscales to max `240×340` via offscreen `<canvas>` (JPEG quality `0.82`) into a compact data URL (`~12–25 KB`). Works both on `addFileToLibrary` (quick metadata/cover extraction via `EpubDocumentModel`) and on document open.
- **PDF cover**: Captures a compact `240×340` JPEG thumbnail from the first rendered `PageView` canvas (page 1) once rendered, calling `updateLibraryDocumentMeta(docId, { coverDataUrl })` if the library item doesn't yet have a cover. Zero extra PDFium renders!
- **Typographic fallback cover**: When a book/paper has no cover image yet (or is a URL paper), `HomePage` renders a tasteful, deterministic muted editorial book-spine/card cover with title, author, and format pill.

### 6.4 Active Reading Time Tracker (`src/viewer/reading_tracker.ts`)

- Mounted in `src/main.ts` whenever a PDF or EPUB is opened.
- Tracks active reading intervals while `document.visibilityState === "visible"` and user interaction (`scroll`, `wheel`, `keydown`, `pointerdown`, `mousemove` throttled, or EPUB `onLocationChange`) occurred within the last `60` seconds.
- Flushes accumulated seconds to `addActiveReadingSeconds(localDateKey(), deltaSec, docId)` every `15` seconds and on `visibilitychange` (hidden) / `pagehide`.
- **Streak semantics** (pure function `computeReadingSummary`):
  - A day counts toward the streak if `activeSeconds >= 60` (at least 1 minute of real reading).
  - If today already has `>= 60s`, streak counts backwards starting from today; if today is still `< 60s` but yesterday had `>= 60s`, streak counts backwards from yesterday so your streak doesn't look broken at 8:00 AM before you've read yet!

### 6.5 Progress Sync from `ReadingPositionPersistence`

- Whenever `ReadingPositionPersistence` saves a reading position (PDF or EPUB), it also updates `progress` (`0..1`) and `progressLabel` (`"Page 12 / 40"` for PDF; `"42% · Ch. 3"` or `"Loc 28 / 64"` for EPUB) via `updateLibraryDocumentMeta(docKey, ...)`, so the Home page's progress bars are always accurate!

### 6.6 Routing in `src/main.ts` & `HomeButton`

- `shouldOpenHomeView(params, hasPending, hasIntendedUrl, newtabBehavior)` (using a non-destructive `hasPendingDocument()` peek in `src/platform/ingest.ts` so `resolveDocumentSource()` still consumes the pending record exactly once):
  1. If `?home=1` is present → **Home**.
  2. If `?picker=1` is present → **Home** (with file picker ready, or triggers file input smoothly — works cleanly on Firefox too!).
  3. If `hasPending` or `hasIntendedUrl` (including dev `?file=`/`?url=`) → **Reader**.
  4. If in extension context:
     - If `newtabBehavior === "home"` → **Home**.
     - If `newtabBehavior === "resume"` → try restoring last document; if none exists, show **Home** instead of the old bare `EmptyState`.
- `HomePage` (`src/ui/controls/home_page.ts` + `styles/home_page.css`):
  - Applies saved wallpaper (`WallpaperManager.applyOnStartup()`) and listens to `Config.subscribe("home_show_reading_stats", ...)` so toggling the preference in Settings live-updates the Home page immediately!
  - Top bar: subtle Hover wordmark, `Library` / `History` tab switcher, `+ Add Books` button (multi-file `<input type="file" multiple accept="...">`), Night Mode icon button, Settings gear icon button.
  - Full-page drag-and-drop overlay: dropping one PDF/EPUB offers instant add-and-open or adds directly to Library (let's make dropping onto the Home page add all dropped files to Library, and if a single file is dropped when the shelf is empty or via a quick toast `"Added to library — Open"`—even better: adding via `+ Add Books` or dropping multiple files adds them right to the shelf and updates the grid immediately; clicking any card opens it in 1 click!).
- `HomeButton` (`src/ui/controls/home_button.ts`):
  - Inside an open PDF or EPUB, clicking the bottom-left Home button navigates directly to `${window.location.pathname}?home=1`! (Clean, fast, zero modal clutter.)

---

## 7. Verification & Test Strategy

1. **Automated tests (`bun test`)**:
   - `test/library_store.test.ts` (with `fake-indexeddb/auto`):
     - Adding multiple PDF & EPUB files to Library (well past 5 items—e.g. 8 books—verifying no eviction!).
     - Recording opens into History (both local & URL items), deduping/updating `openCount`, keeping History separate from Library removal (`clearHistory` preserves Library; `removeFromLibrary` deletes blob from `files` store).
     - `openLibraryDocument` parks local bytes into pending store and resolves URL items cleanly.
     - Legacy migration from `hover-pending-pdf`'s `recent-documents` imports existing books into `hover-library` once without duplicating.
   - `test/reading_stats.test.ts`:
     - Pure `computeReadingSummary` tests: 0 activity, today-only streak (1 day), yesterday-alive streak (morning before reading), consecutive multi-day streak, broken streak after 2-day gap, `< 60s` threshold not inflating streak, local `YYYY-MM-DD` key formatting.
     - `shouldOpenHomeView` routing tests covering `?home=1`, `?url=`, pending file handoff, `newtab_behavior: "home"` vs `"resume"`, and empty library fallback.
2. **Full repo check & builds**:
   - `bun run check` (`typecheck` all 4 tsconfigs, `check:layers`, all PDF + EPUB + Library/Stats tests).
   - `bun run build:chrome` and `bun run build:firefox`.

---

## 8. What's Left to the Builder

- Exact editorial cover color palette (deterministic hash of title/id across 5–6 calm muted book-cloth tones for typographic fallback covers).
- Exact relative-time formatting thresholds ("Just now", "2h ago", "Yesterday", "Dec 10").
- Whether `EmptyState` stays as a small unused fallback or is cleanly superseded by `HomePage`'s empty shelf state.
