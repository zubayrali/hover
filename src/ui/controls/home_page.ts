import { Config } from "../settings/config.js";
import { Settings } from "../settings/settings.js";
import {
  SUPPORTED_FILE_ACCEPT,
  detectFormatFromFile,
  isSupportedFile,
} from "../../platform/format.js";
import { extractEpubQuickMeta } from "../../platform/covers.js";
import {
  addFileToLibrary,
  clearHistory,
  getContinueReadingItem,
  getReadingSummary,
  listHistoryEntries,
  listLibraryItems,
  migrateLegacyRecentsIfNeeded,
  openLibraryDocument,
  removeFromLibrary,
  removeHistoryEntry,
  updateLibraryDocumentMeta,
} from "../../platform/library_store.js";

import type {
  HistoryEntry,
  LibraryItem,
  ReadingSummary,
} from "../../platform/library_store.js";

type HomeTab = "library" | "history";
type LibraryFilter = "all" | "in-progress" | "epub" | "pdf";

const COVER_TONES = [
  { bg: "#2b3a4a", fg: "#eef2f6", accent: "#90b4d4" },
  { bg: "#3b3248", fg: "#f3eff7", accent: "#c5b3db" },
  { bg: "#2c4237", fg: "#edf5f0", accent: "#98c9ae" },
  { bg: "#4a362c", fg: "#f7f1ed", accent: "#d8b099" },
  { bg: "#3e3a32", fg: "#f5f3ee", accent: "#c8beaa" },
  { bg: "#253944", fg: "#edf4f7", accent: "#8cbdd3" },
];

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      default:
        return "&quot;";
    }
  });
}

function toneForId(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return COVER_TONES[Math.abs(hash) % COVER_TONES.length];
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatRelativeTime(timestamp: number | null): string {
  if (!timestamp) return "Added to library";
  const diffMs = Date.now() - timestamp;
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(new Date(timestamp));
}

function historyGroupLabel(timestamp: number): "Today" | "Yesterday" | "Earlier" {
  const now = new Date();
  const target = new Date(timestamp);
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  if (target.getTime() >= startOfToday) return "Today";
  if (target.getTime() >= startOfYesterday) return "Yesterday";
  return "Earlier";
}

function renderCoverMarkup(
  item: Pick<LibraryItem, "id" | "title" | "author" | "format" | "coverDataUrl">,
  compact = false,
): string {
  if (item.coverDataUrl) {
    return `<img class="hp-cover-img" src="${escapeHtml(item.coverDataUrl)}" alt="" loading="lazy" />`;
  }
  const tone = toneForId(item.id);
  const fmt = item.format === "epub" ? "EPUB" : "PDF";
  return `
    <div class="hp-cover-fallback ${compact ? "hp-cover-fallback-sm" : ""}" style="background:${tone.bg};color:${tone.fg};--hp-cover-accent:${tone.accent}">
      <span class="hp-cover-spine"></span>
      <span class="hp-cover-fmt">${fmt}</span>
      <span class="hp-cover-title">${escapeHtml(item.title)}</span>
      ${!compact && item.author ? `<span class="hp-cover-author">${escapeHtml(item.author)}</span>` : ""}
    </div>
  `;
}

/**
 * Full-screen new-tab Home / Library / History page.
 *
 * Renders directly inside `#window-container` over Hover's wallpaper without
 * loading PDFium WASM or `foliate-js`, keeping new-tab paint instant.
 */
export class HomePage {
  #root: HTMLElement;
  #el: HTMLDivElement | null = null;
  #fileInput: HTMLInputElement | null = null;
  #settings: Settings;
  #toastEl: HTMLDivElement | null = null;
  #toastTimer: ReturnType<typeof setTimeout> | null = null;

  #activeTab: HomeTab = "library";
  #filter: LibraryFilter = "all";
  #query = "";

  #library: LibraryItem[] = [];
  #history: HistoryEntry[] = [];
  #continueItem: HistoryEntry | LibraryItem | null = null;
  #summary: ReadingSummary = {
    todayMinutes: 0,
    streakDays: 0,
    inProgressCount: 0,
  };
  #showStats = true;
  #unsubStats: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.#root = root;
    this.#settings = new Settings(null, (msg: string) => this.#showToast(msg));
    this.#showStats = Boolean(Config.get("home_show_reading_stats"));
  }

  async initialize(options: { autoOpenPicker?: boolean } = {}): Promise<void> {
    document.title = "Hover — Library";
    document.body.classList.add("hover-home-active");

    await this.#settings.applyOnStartup();
    await migrateLegacyRecentsIfNeeded();
    await this.#reloadData();

    this.#createShell();
    this.#renderAll();

    this.#unsubStats = Config.subscribe("home_show_reading_stats", (val) => {
      this.#showStats = Boolean(val);
      this.#renderMomentum();
    });

    if (options.autoOpenPicker) {
      this.#fileInput?.click();
    }
  }

  async #reloadData(): Promise<void> {
    const [library, history, continueItem, summary] = await Promise.all([
      listLibraryItems(),
      listHistoryEntries(),
      getContinueReadingItem(),
      getReadingSummary(),
    ]);
    this.#library = library;
    this.#history = history;
    this.#continueItem = continueItem;
    this.#summary = summary;
  }

  #createShell(): void {
    const wrap = document.createElement("div");
    wrap.className = "hp-root";
    wrap.innerHTML = `
      <div class="hp-drop-overlay" hidden>
        <div class="hp-drop-card">Drop PDF or EPUB files to add to your Library</div>
      </div>
      <div class="hp-shell">
        <header class="hp-header">
          <div class="hp-brand">
            <span class="hp-brand-mark" aria-hidden="true"></span>
            <span class="hp-brand-name">Hover</span>
          </div>
          <nav class="hp-tabs" role="tablist" aria-label="Home views">
            <button type="button" class="hp-tab active" role="tab" data-tab="library" aria-selected="true">Library</button>
            <button type="button" class="hp-tab" role="tab" data-tab="history" aria-selected="false">History</button>
          </nav>
          <div class="hp-header-actions">
            <button type="button" class="hp-add-btn" data-action="add-books">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <line x1="12" y1="5" x2="12" y2="19"/>
                <line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
              <span>Add Books</span>
            </button>
            <button type="button" class="hp-icon-btn" data-action="night-mode" title="Toggle Night Mode" aria-label="Toggle Night Mode">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
              </svg>
            </button>
            <button type="button" class="hp-icon-btn" data-action="settings" title="Settings" aria-label="Settings">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="3"/>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
              </svg>
            </button>
          </div>
        </header>

        <div class="hp-momentum-slot"></div>
        <div class="hp-continue-slot"></div>
        <main class="hp-main-slot"></main>
      </div>
      <input type="file" class="hp-file-input" accept="${SUPPORTED_FILE_ACCEPT}" multiple hidden />
    `;

    this.#root.replaceChildren(wrap);
    this.#el = wrap;
    this.#fileInput = wrap.querySelector<HTMLInputElement>(".hp-file-input");

    this.#bindShellEvents(wrap);
  }

  #bindShellEvents(wrap: HTMLElement): void {
    wrap.querySelectorAll<HTMLButtonElement>(".hp-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab as HomeTab;
        if (!tab || tab === this.#activeTab) return;
        this.#activeTab = tab;
        wrap.querySelectorAll<HTMLButtonElement>(".hp-tab").forEach((b) => {
          const active = b.dataset.tab === tab;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", String(active));
        });
        this.#renderMain();
      });
    });

    wrap
      .querySelector('[data-action="add-books"]')
      ?.addEventListener("click", () => {
        if (!this.#fileInput) return;
        this.#fileInput.value = "";
        this.#fileInput.click();
      });

    wrap
      .querySelector('[data-action="night-mode"]')
      ?.addEventListener("click", () => {
        const isNight = document.body.classList.toggle("night-mode");
        void Config.set("night_mode_last", isNight);
      });

    wrap
      .querySelector('[data-action="settings"]')
      ?.addEventListener("click", () => {
        void this.#settings.open();
      });

    this.#fileInput?.addEventListener("change", () => {
      const files = Array.from(this.#fileInput?.files ?? []);
      if (files.length > 0) void this.#importFiles(files);
    });

    // Full-page drag & drop onto Home adds directly to the Library shelf.
    const dropOverlay = wrap.querySelector<HTMLElement>(".hp-drop-overlay");
    let dragDepth = 0;
    window.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      dragDepth++;
      if (dropOverlay) dropOverlay.hidden = false;
    });
    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 && dropOverlay) dropOverlay.hidden = true;
    });
    window.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    });
    window.addEventListener("drop", (e) => {
      const files = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
        isSupportedFile(f),
      );
      dragDepth = 0;
      if (dropOverlay) dropOverlay.hidden = true;
      if (files.length === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void this.#importFiles(files);
    });
  }

  async #importFiles(files: File[]): Promise<void> {
    const supported = files.filter((f) => isSupportedFile(f));
    if (supported.length === 0) {
      this.#showToast("Choose a PDF or EPUB file");
      return;
    }

    let addedCount = 0;
    const epubQueue: Array<{ id: string; file: File }> = [];
    for (const file of supported) {
      try {
        const item = await addFileToLibrary(file);
        addedCount++;
        if (detectFormatFromFile(file) === "epub" && !item.coverDataUrl) {
          epubQueue.push({ id: item.id, file });
        }
      } catch (err) {
        console.warn("[Home] Failed to add file:", file.name, err);
      }
    }

    await this.#reloadData();
    this.#renderAll();

    if (addedCount === 1) {
      this.#showToast(`Added "${supported[0].name}" to Library`);
    } else if (addedCount > 1) {
      this.#showToast(`Added ${addedCount} books to Library`);
    }

    // Lazily enrich newly added EPUBs with real title, author, and cover art.
    for (const entry of epubQueue) {
      const meta = await extractEpubQuickMeta(entry.file);
      if (meta.title || meta.author || meta.coverDataUrl) {
        await updateLibraryDocumentMeta(entry.id, meta);
        await this.#reloadData();
        this.#renderAll();
      }
    }
  }

  async #openById(id: string): Promise<void> {
    try {
      const result = await openLibraryDocument(id);
      if (result.kind === "url") {
        window.location.href = `${window.location.pathname}?url=${encodeURIComponent(result.url)}`;
      } else {
        window.location.href = window.location.pathname;
      }
    } catch (err) {
      console.error("[Home] Failed to open document:", err);
      this.#showToast("Could not open that document");
    }
  }

  #renderAll(): void {
    this.#renderMomentum();
    this.#renderContinueCard();
    this.#renderMain();
  }

  #renderMomentum(): void {
    const slot = this.#el?.querySelector<HTMLElement>(".hp-momentum-slot");
    if (!slot) return;
    if (!this.#showStats) {
      slot.innerHTML = "";
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    const { todayMinutes, streakDays, inProgressCount } = this.#summary;
    const todayLabel =
      todayMinutes > 0 ? `${todayMinutes} min read today` : "Ready to read today";
    const streakLabel =
      streakDays === 1
        ? "1-day streak"
        : streakDays > 1
          ? `${streakDays}-day streak`
          : "Start a streak";
    const activeLabel =
      inProgressCount === 1
        ? "1 book in progress"
        : `${inProgressCount} in progress`;

    slot.innerHTML = `
      <div class="hp-momentum-strip">
        <span class="hp-momentum-item"><strong>${escapeHtml(todayLabel)}</strong></span>
        <span class="hp-momentum-dot" aria-hidden="true">·</span>
        <span class="hp-momentum-item">${escapeHtml(streakLabel)}</span>
        <span class="hp-momentum-dot" aria-hidden="true">·</span>
        <span class="hp-momentum-item">${escapeHtml(activeLabel)}</span>
      </div>
    `;
  }

  #renderContinueCard(): void {
    const slot = this.#el?.querySelector<HTMLElement>(".hp-continue-slot");
    if (!slot) return;
    const item = this.#continueItem;
    if (!item) {
      slot.innerHTML = "";
      return;
    }

    const lastTime =
      "openedAt" in item ? item.openedAt : item.lastOpenedAt;
    const pct = Math.round((item.progress ?? 0) * 100);
    const fmtLabel = item.format === "epub" ? "EPUB" : "PDF";
    const progressText = item.progressLabel
      ? `${item.progressLabel} · ${pct}%`
      : pct > 0
        ? `${pct}% read`
        : "Not started yet";

    slot.innerHTML = `
      <section class="hp-continue-section" aria-label="Continue Reading">
        <div class="hp-section-kicker">Continue Reading</div>
        <div class="hp-continue-card" data-open-id="${escapeHtml(item.id)}" role="button" tabindex="0">
          <div class="hp-continue-cover">
            ${renderCoverMarkup(item)}
          </div>
          <div class="hp-continue-info">
            <div class="hp-continue-meta-top">
              <span class="hp-badge hp-badge-${item.format}">${fmtLabel}</span>
              <span class="hp-continue-time">${escapeHtml(formatRelativeTime(lastTime))}</span>
            </div>
            <h1 class="hp-continue-title">${escapeHtml(item.title)}</h1>
            ${item.author ? `<div class="hp-continue-author">${escapeHtml(item.author)}</div>` : ""}
            <div class="hp-continue-progress-wrap">
              <div class="hp-progress-track">
                <div class="hp-progress-fill" style="width:${pct}%"></div>
              </div>
              <span class="hp-continue-progress-label">${escapeHtml(progressText)}</span>
            </div>
            <div class="hp-continue-cta-row">
              <span class="hp-continue-cta">Continue Reading →</span>
            </div>
          </div>
        </div>
      </section>
    `;

    const card = slot.querySelector<HTMLElement>(".hp-continue-card");
    const open = (): void => {
      void this.#openById(item.id);
    };
    card?.addEventListener("click", open);
    card?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
  }

  #renderMain(): void {
    const slot = this.#el?.querySelector<HTMLElement>(".hp-main-slot");
    if (!slot) return;
    if (this.#activeTab === "history") {
      this.#renderHistory(slot);
    } else {
      this.#renderLibrary(slot);
    }
  }

  #filteredLibrary(): LibraryItem[] {
    const q = this.#query.trim().toLowerCase();
    return this.#library.filter((item) => {
      if (this.#filter === "epub" && item.format !== "epub") return false;
      if (this.#filter === "pdf" && item.format !== "pdf") return false;
      if (
        this.#filter === "in-progress" &&
        !(item.progress > 0 && item.progress < 0.98)
      ) {
        return false;
      }
      if (q) {
        const hay = `${item.title} ${item.author ?? ""} ${item.name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  #renderLibrary(slot: HTMLElement): void {
    if (this.#library.length === 0) {
      slot.innerHTML = `
        <div class="hp-empty-shelf">
          <div class="hp-empty-icon">
            <svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
            </svg>
          </div>
          <h2>Build your reading shelf</h2>
          <p>Drop PDFs or EPUB books anywhere here so every new tab invites you to read instead of scroll.</p>
          <button type="button" class="hp-empty-cta">Choose PDFs or EPUBs…</button>
        </div>
      `;
      slot.querySelector(".hp-empty-cta")?.addEventListener("click", () => {
        if (!this.#fileInput) return;
        this.#fileInput.value = "";
        this.#fileInput.click();
      });
      return;
    }

    const filtered = this.#filteredLibrary();
    const filters: Array<{ id: LibraryFilter; label: string }> = [
      { id: "all", label: `All (${this.#library.length})` },
      { id: "in-progress", label: "In Progress" },
      { id: "epub", label: "EPUB" },
      { id: "pdf", label: "PDF" },
    ];

    slot.innerHTML = `
      <div class="hp-toolbar">
        <div class="hp-filters" role="group" aria-label="Filter library">
          ${filters
            .map(
              (f) =>
                `<button type="button" class="hp-filter-pill ${this.#filter === f.id ? "active" : ""}" data-filter="${f.id}">${f.label}</button>`,
            )
            .join("")}
        </div>
        <div class="hp-search-wrap">
          <input type="search" class="hp-search-input" placeholder="Search library…" value="${escapeHtml(this.#query)}" aria-label="Search library" />
        </div>
      </div>
      <div class="hp-book-grid">
        ${filtered
          .map((item) => {
            const pct = Math.round((item.progress ?? 0) * 100);
            const fmt = item.format === "epub" ? "EPUB" : "PDF";
            return `
              <article class="hp-book-card" data-open-id="${escapeHtml(item.id)}" tabindex="0" role="button">
                <button type="button" class="hp-book-remove" data-remove-id="${escapeHtml(item.id)}" title="Remove from library" aria-label="Remove ${escapeHtml(item.title)} from library">×</button>
                <div class="hp-book-cover">
                  ${renderCoverMarkup(item)}
                  <div class="hp-book-cover-progress">
                    <div class="hp-book-cover-progress-fill" style="width:${pct}%"></div>
                  </div>
                </div>
                <div class="hp-book-meta">
                  <div class="hp-book-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
                  <div class="hp-book-sub">
                    <span class="hp-badge hp-badge-${item.format}">${fmt}</span>
                    <span>${pct > 0 ? `${pct}%` : formatSize(item.size)}</span>
                  </div>
                </div>
              </article>
            `;
          })
          .join("")}
        <button type="button" class="hp-book-card hp-book-add-card">
          <span class="hp-add-card-plus">+</span>
          <span class="hp-add-card-label">Add PDF or EPUB</span>
        </button>
      </div>
    `;

    slot.querySelectorAll<HTMLButtonElement>(".hp-filter-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.#filter = btn.dataset.filter as LibraryFilter;
        this.#renderLibrary(slot);
      });
    });

    const searchInput = slot.querySelector<HTMLInputElement>(".hp-search-input");
    searchInput?.addEventListener("input", () => {
      this.#query = searchInput.value;
      const caret = searchInput.selectionStart ?? this.#query.length;
      this.#renderLibrary(slot);
      const nextInput = slot.querySelector<HTMLInputElement>(".hp-search-input");
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(caret, caret);
      }
    });

    slot.querySelectorAll<HTMLElement>(".hp-book-card[data-open-id]").forEach((card) => {
      const id = card.dataset.openId!;
      card.addEventListener("click", (e) => {
        if ((e.target as Element).closest(".hp-book-remove")) return;
        void this.#openById(id);
      });
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void this.#openById(id);
        }
      });
    });

    slot.querySelectorAll<HTMLButtonElement>(".hp-book-remove").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = btn.dataset.removeId!;
        await removeFromLibrary(id);
        await this.#reloadData();
        this.#renderAll();
        this.#showToast("Removed from library");
      });
    });

    slot.querySelector(".hp-book-add-card")?.addEventListener("click", () => {
      if (!this.#fileInput) return;
      this.#fileInput.value = "";
      this.#fileInput.click();
    });
  }

  #renderHistory(slot: HTMLElement): void {
    if (this.#history.length === 0) {
      slot.innerHTML = `
        <div class="hp-empty-shelf">
          <h2>No reading history yet</h2>
          <p>Documents you open—local books and web papers alike—will appear here.</p>
        </div>
      `;
      return;
    }

    const groups = new Map<"Today" | "Yesterday" | "Earlier", HistoryEntry[]>();
    for (const entry of this.#history) {
      const g = historyGroupLabel(entry.openedAt);
      const list = groups.get(g) ?? [];
      list.push(entry);
      groups.set(g, list);
    }

    const order: Array<"Today" | "Yesterday" | "Earlier"> = [
      "Today",
      "Yesterday",
      "Earlier",
    ];

    slot.innerHTML = `
      <div class="hp-toolbar">
        <div class="hp-history-count">${this.#history.length} opened ${this.#history.length === 1 ? "document" : "documents"}</div>
        <button type="button" class="hp-clear-history-btn">Clear history</button>
      </div>
      <div class="hp-history-groups">
        ${order
          .filter((g) => (groups.get(g)?.length ?? 0) > 0)
          .map((g) => {
            const rows = groups.get(g)!;
            return `
              <section class="hp-history-group">
                <div class="hp-section-kicker">${g}</div>
                <div class="hp-history-list">
                  ${rows
                    .map((entry) => {
                      const canOpen = Boolean(entry.url || entry.hasLocalData);
                      const kind = entry.url ? "Link" : "Local";
                      const fmt = entry.format === "epub" ? "EPUB" : "PDF";
                      const pct = Math.round((entry.progress ?? 0) * 100);
                      return `
                        <div class="hp-history-row ${canOpen ? "" : "hp-history-row-unavailable"}" data-open-id="${escapeHtml(entry.id)}" role="button" tabindex="0">
                          <div class="hp-history-thumb">${renderCoverMarkup(entry, true)}</div>
                          <div class="hp-history-info">
                            <div class="hp-history-title">${escapeHtml(entry.title)}</div>
                            <div class="hp-history-meta">
                              <span class="hp-badge hp-badge-${entry.format}">${fmt}</span>
                              <span>${kind}</span>
                              ${pct > 0 ? `<span>· ${pct}%</span>` : ""}
                              ${entry.size > 0 ? `<span>· ${formatSize(entry.size)}</span>` : ""}
                              <span>· ${formatRelativeTime(entry.openedAt)}</span>
                              ${!canOpen ? `<span>· Removed from library</span>` : ""}
                            </div>
                          </div>
                          <button type="button" class="hp-history-remove" data-remove-history="${escapeHtml(entry.id)}" title="Remove from history" aria-label="Remove from history">×</button>
                        </div>
                      `;
                    })
                    .join("")}
                </div>
              </section>
            `;
          })
          .join("")}
      </div>
    `;

    slot.querySelector(".hp-clear-history-btn")?.addEventListener("click", async () => {
      await clearHistory();
      await this.#reloadData();
      this.#renderAll();
      this.#showToast("Cleared reading history");
    });

    slot.querySelectorAll<HTMLElement>(".hp-history-row").forEach((row) => {
      if (row.classList.contains("hp-history-row-unavailable")) return;
      const id = row.dataset.openId!;
      row.addEventListener("click", (e) => {
        if ((e.target as Element).closest(".hp-history-remove")) return;
        void this.#openById(id);
      });
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void this.#openById(id);
        }
      });
    });

    slot.querySelectorAll<HTMLButtonElement>(".hp-history-remove").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        await removeHistoryEntry(btn.dataset.removeHistory!);
        await this.#reloadData();
        this.#renderAll();
      });
    });
  }

  #showToast(message: string): void {
    if (!this.#toastEl) {
      this.#toastEl = document.createElement("div");
      this.#toastEl.className = "hp-toast";
      document.body.appendChild(this.#toastEl);
    }
    this.#toastEl.textContent = message;
    this.#toastEl.classList.add("visible");
    if (this.#toastTimer) clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => {
      this.#toastEl?.classList.remove("visible");
    }, 2400);
  }

  destroy(): void {
    this.#unsubStats?.();
    this.#unsubStats = null;
    this.#toastEl?.remove();
    this.#el?.remove();
    document.body.classList.remove("hover-home-active");
  }
}
