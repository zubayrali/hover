import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import "fake-indexeddb/auto";
import { buildMinimalEpub } from "./support/epub_fixture.js";

(globalThis as any).__TARGET__ = "chrome";
(globalThis as any).window = {
  location: { protocol: "chrome-extension:", search: "" },
};
(globalThis as any).chrome = {
  runtime: {
    id: "test-extension",
    onMessage: { addListener: () => {}, removeListener: () => {} },
    sendMessage: async () => ({}),
  },
};

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error(`deleteDatabase(${name}) blocked`));
  });
}

function pdfFile(name: string, extra = ""): File {
  const bytes = new TextEncoder().encode(`%PDF-1.4\n%${name}${extra}\n`);
  return new File([bytes], name, { type: "application/pdf" });
}

function epubFile(name: string): File {
  return new File([buildMinimalEpub({ title: name })], name, {
    type: "application/epub+zip",
  });
}

describe("hover-library IndexedDB store", () => {
  let library: typeof import("../src/platform/library_store.js");
  let ingest: typeof import("../src/platform/ingest.js");

  beforeAll(async () => {
    library = await import("../src/platform/library_store.js");
    ingest = await import("../src/platform/ingest.js");
  });

  beforeEach(async () => {
    await deleteDb("hover-library");
    await deleteDb("hover-pending-pdf");
  });

  test("stores more than 5 books in Library without eviction", async () => {
    for (let i = 0; i < 8; i++) {
      await library.addFileToLibrary(
        i % 2 === 0 ? pdfFile(`paper-${i}.pdf`) : epubFile(`book-${i}.epub`),
      );
    }

    const items = await library.listLibraryItems();
    expect(items).toHaveLength(8);
    expect(items.filter((x) => x.format === "epub")).toHaveLength(4);
    expect(items.filter((x) => x.format === "pdf")).toHaveLength(4);
  });

  test("keeps Library and History isolated on clearHistory and removeFromLibrary", async () => {
    const added = await library.addFileToLibrary(epubFile("clean-code.epub"), {
      title: "Clean Code",
      author: "Robert Martin",
    });

    await library.recordDocumentOpened({
      data: buildMinimalEpub({ title: "clean-code.epub" }),
      name: "clean-code.epub",
      url: null,
      format: "epub",
    });
    await library.recordDocumentOpened({
      data: new TextEncoder().encode("%PDF-1.4\n").buffer,
      name: "arxiv.pdf",
      url: "https://arxiv.org/pdf/2501.19393",
      format: "pdf",
    });

    const hist = await library.listHistoryEntries();
    expect(hist).toHaveLength(2);

    // Clearing history must NOT remove books from Library
    await library.clearHistory();
    expect(await library.listHistoryEntries()).toHaveLength(0);
    expect((await library.listLibraryItems()).map((i) => i.id)).toContain(
      added.id,
    );

    // Removing from Library deletes the book and its bytes
    await library.removeFromLibrary(added.id);
    expect(await library.listLibraryItems()).toHaveLength(0);
  });

  test("openLibraryDocument parks local bytes and resolves URL entries", async () => {
    const added = await library.addFileToLibrary(pdfFile("guide.pdf"));
    const localRes = await library.openLibraryDocument(added.id);
    expect(localRes).toEqual({ kind: "local" });
    expect(await ingest.hasPendingDocument()).toBe(true);

    const consumed = await ingest.resolveDocumentSource();
    expect(consumed?.name).toBe("guide.pdf");
    expect(await ingest.hasPendingDocument()).toBe(false);

    const urlItem = await library.recordDocumentOpened({
      data: new TextEncoder().encode("%PDF-1.4\n").buffer,
      name: "remote.pdf",
      url: "https://example.com/remote.pdf",
      format: "pdf",
    });
    expect(await library.openLibraryDocument(urlItem.id)).toEqual({
      kind: "url",
      url: "https://example.com/remote.pdf",
    });
  });

  test("tracks active reading stats and updates book progress cleanly", async () => {
    const item = await library.addFileToLibrary(epubFile("habit.epub"));
    await library.updateLibraryDocumentMeta(item.id, {
      progress: 0.45,
      progressLabel: "45%",
    });
    await library.addActiveReadingSeconds("2026-12-12", 240, item.id);
    await library.addActiveReadingSeconds("2026-12-13", 360, item.id);

    const summary = await library.getReadingSummary("2026-12-13");
    expect(summary).toEqual({
      todayMinutes: 6,
      streakDays: 2,
      inProgressCount: 1,
    });
  });

  test("migrates legacy recent-documents from hover-pending-pdf once", async () => {
    await ingest.ingestFile(pdfFile("legacy.pdf"));
    await ingest.resolveDocumentSource();

    await library.migrateLegacyRecentsIfNeeded();
    const items = await library.listLibraryItems();
    const history = await library.listHistoryEntries();
    expect(items.some((i) => i.name === "legacy.pdf")).toBe(true);
    expect(history.some((h) => h.name === "legacy.pdf")).toBe(true);

    // Second call is a no-op
    await library.migrateLegacyRecentsIfNeeded();
    expect(await library.listLibraryItems()).toHaveLength(1);
  });
});
