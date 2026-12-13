# Home Page, Persistent Library & Reading History Implementation Plan

**Goal:** Add a fast, calm new-tab Home page with an uncapped persistent PDF/EPUB Library, chronological Reading History, cover thumbnails, live progress bars, optional local reading momentum stats, and configurable new-tab behavior.

**Architecture:** Route new tabs (`newtab_behavior === "home"`) and `?home=1` inside `index.html` directly to `HomePage` without loading PDFium WASM or `foliate-js`. Back Library metadata, file bytes, opening history, and daily reading stats with a dedicated `"hover-library"` IndexedDB (`metadata`, `files`, `history`, `reading_stats`) with one-time migration from legacy `recent-documents`.

**Tech Stack:** Vanilla TypeScript (ES2022/ESNext), Vite 7, Bun (`bun test`), IndexedDB (`fake-indexeddb` in tests).

**Spec:** `docs/superpowers/specs/2026-12-13-home-library-page-design.md`

## Tasks
1. **Task 1**: Add `newtab_behavior` and `home_show_reading_stats` to `Config`, non-destructive `hasPendingDocument()` peek in `ingest.ts`, pure `shouldOpenHomeView()` and `computeReadingSummary()` helpers, plus unit tests (`test/reading_stats.test.ts`).
2. **Task 2**: Implement `src/platform/library_store.ts` (`hover-library` IDB with `metadata`, `files`, `history`, `reading_stats`, uncapped library, history isolation, legacy migration) and `test/library_store.test.ts`.
3. **Task 3**: Implement `src/platform/covers.ts` (EPUB cover + PDF canvas thumbnail downscaler), `src/viewer/reading_tracker.ts` (visible-tab active reading tracker), and progress syncing in `src/viewer/reading_position.ts`.
4. **Task 4**: Make `Settings` support `wm: SplitWindowManager | null` and add the **Home & New Tab** preference controls (`newtab_behavior`, `home_show_reading_stats`).
5. **Task 5**: Build `src/ui/controls/home_page.ts`, `styles/home_page.css`, import in `styles/index.css`, and simplify `src/ui/controls/home_button.ts` to navigate to `?home=1`.
6. **Task 6**: Wire `src/main.ts` (Home routing without loading PDF/EPUB engines, Library open recording, EPUB/PDF cover capture, active reading tracker), update `README.md`, and verify with `bun run check` and Chrome/Firefox builds.
