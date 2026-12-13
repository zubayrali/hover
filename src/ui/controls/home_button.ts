import {
  ingestFile,
  listRecentDocuments,
  openRecentDocument,
} from "../../platform/ingest.js";
import { SUPPORTED_FILE_ACCEPT } from "../../platform/format.js";

import type { RecentDocument } from "../../platform/ingest.js";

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

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDate(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(timestamp));
}

export class HomeButton {
  button: HTMLButtonElement;
  overlay: HTMLElement | null = null;
  fileInput: HTMLInputElement;
  #onEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.#close();
  };

  constructor() {
    this.#createDOM();
  }

  #createDOM() {
    this.button = document.createElement("button");
    this.button.className = "home-button";
    this.button.title = "Home";
    this.button.setAttribute("aria-label", "Open home");
    this.button.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 10.5 12 3l9 7.5"/>
        <path d="M5.5 9.5V21h13V9.5"/>
        <path d="M9.5 21v-6h5v6"/>
      </svg>
    `;
    this.button.addEventListener("click", () => void this.open());
    document.body.appendChild(this.button);

    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.accept = SUPPORTED_FILE_ACCEPT;
    this.fileInput.hidden = true;
    document.body.appendChild(this.fileInput);
    this.fileInput.addEventListener("change", async () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      try {
        this.#setStatus("Opening file…");
        await ingestFile(file);
        window.location.href = window.location.pathname;
      } catch (error) {
        console.error("[Home] Failed to open file:", error);
        this.#setStatus("Failed to open file");
      }
    });
  }

  async open() {
    if (this.overlay) return;
    const overlay = document.createElement("div");
    overlay.className = "file-menu-modal-overlay home-overlay";
    overlay.innerHTML = `
      <div class="file-menu-modal home-modal" role="dialog" aria-modal="true" aria-label="Home">
        <div class="file-menu-modal-header">
          <h2>Home</h2>
          <button class="file-menu-modal-close" aria-label="Close">×</button>
        </div>
        <div class="file-menu-modal-content home-content">
          <button class="home-choose-btn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="12" y1="18" x2="12" y2="11"/>
              <polyline points="9 14 12 11 15 14"/>
            </svg>
            Choose File…
          </button>
          <div class="home-section-label">Recent Documents</div>
          <div class="home-recent-list"></div>
          <div class="home-status" role="status"></div>
        </div>
      </div>
    `;
    this.overlay = overlay;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add("visible"));

    overlay.querySelector(".file-menu-modal-close")?.addEventListener(
      "click",
      () => this.#close(),
    );
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) this.#close();
    });
    overlay.querySelector(".home-choose-btn")?.addEventListener("click", () => {
      this.fileInput.value = "";
      this.fileInput.click();
    });

    document.addEventListener("keydown", this.#onEscape);

    await this.#renderRecents();
  }

  #close() {
    if (!this.overlay) return;
    const overlay = this.overlay;
    this.overlay = null;
    document.removeEventListener("keydown", this.#onEscape);
    overlay.classList.remove("visible");
    setTimeout(() => overlay.remove(), 300);
  }

  #setStatus(message: string) {
    const status = this.overlay?.querySelector(".home-status");
    if (status) status.textContent = message;
  }

  async #renderRecents() {
    const list = this.overlay?.querySelector(".home-recent-list");
    if (!list) return;
    let recents: RecentDocument[] = [];
    try {
      recents = await listRecentDocuments();
    } catch (error) {
      console.warn("[Home] Failed to load recent PDFs:", error);
    }

    if (!recents.length) {
      list.innerHTML = `<div class="home-empty">PDFs and EPUBs you open will appear here.</div>`;
      return;
    }

    list.innerHTML = recents
      .map((item) => {
        const kind = item.url ? "Link" : "Local";
        const fmt =
          item.format ??
          (item.name.toLowerCase().endsWith(".epub") ? "epub" : "pdf");
        const fmtLabel = fmt === "epub" ? "EPUB" : "PDF";
        const icon = item.url
          ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`
          : fmt === "epub"
            ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`
            : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
        return `
          <button class="home-recent-item" data-id="${escapeHtml(item.id)}">
            <span class="home-recent-icon">${icon}</span>
            <span class="home-recent-text">
              <span class="home-recent-name">${escapeHtml(item.name)}</span>
              <span class="home-recent-meta"><span class="home-recent-badge home-recent-badge-${fmt}">${fmtLabel}</span> · ${kind} · ${formatSize(item.size)} · ${formatDate(item.openedAt)}</span>
            </span>
          </button>
        `;
      })
      .join("");

    list.querySelectorAll<HTMLButtonElement>(".home-recent-item").forEach(
      (button) => {
        button.addEventListener("click", () => {
          const id = button.dataset.id;
          const item = recents.find((entry) => entry.id === id);
          if (!item) return;
          if (item.url) {
            window.location.href = `${window.location.pathname}?url=${encodeURIComponent(item.url)}`;
            return;
          }
          void this.#openLocalRecent(id, button);
        });
      },
    );
  }

  async #openLocalRecent(id: string, button: HTMLButtonElement) {
    try {
      button.disabled = true;
      this.#setStatus("Opening PDF…");
      await openRecentDocument(id);
      window.location.href = window.location.pathname;
    } catch (error) {
      console.error("[Home] Failed to open recent PDF:", error);
      button.disabled = false;
      this.#setStatus("Could not open that PDF");
    }
  }
}
