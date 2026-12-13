import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import "fake-indexeddb/auto";
import { buildMinimalEpub } from "../support/epub_fixture.js";

type FormatModule = typeof import("../../src/platform/format.js");
type IngestModule = typeof import("../../src/platform/ingest.js");
type ReadingPositionModule = typeof import("../../src/viewer/reading_position_state.js");

const TEST_DB_NAME = "hover-pending-pdf";
const location = { protocol: "chrome-extension:", search: "" };

(globalThis as any).__TARGET__ = "chrome";
(globalThis as any).window = { location };
(globalThis as any).chrome = {
  runtime: {
    id: "test-extension",
    onMessage: {
      addListener: () => {},
      removeListener: () => {},
    },
    sendMessage: async () => ({}),
  },
};

let formatMod: FormatModule;
let ingest: IngestModule;
let readingPosition: ReadingPositionModule;

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(TEST_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("deleteDatabase blocked"));
  });
}

function pdfFile(name: string): File {
  const bytes = new TextEncoder().encode("%PDF-1.4\n%test fixture\n");
  return new File([bytes], name, { type: "application/pdf" });
}

function epubFile(name: string, mime = "application/epub+zip"): File {
  return new File([buildMinimalEpub({ title: name })], name, { type: mime });
}

describe("EPUB format detection and multi-format ingest persistence", () => {
  beforeAll(async () => {
    formatMod = await import("../../src/platform/format.js");
    ingest = await import("../../src/platform/ingest.js");
    readingPosition = await import("../../src/viewer/reading_position_state.js");
  });

  beforeEach(async () => {
    location.search = "";
    await deleteDatabase();
  });

  test("detects PDF and EPUB from magic bytes, extensions, and missing/generic MIME types", () => {
    const pdfBuf = new TextEncoder().encode("%PDF-1.7\n").buffer;
    const epubBuf = buildMinimalEpub();
    const junkBuf = new TextEncoder().encode("hello plain text").buffer;

    expect(formatMod.detectFormatFromBuffer(pdfBuf, "doc")).toBe("pdf");
    expect(formatMod.detectFormatFromBuffer(epubBuf, "download")).toBe("epub");
    expect(formatMod.detectFormatFromBuffer(junkBuf, "notes.txt")).toBeNull();

    // Browsers often report "" or "application/octet-stream" for local .epub files.
    const emptyMimeEpub = epubFile("book.epub", "");
    const octetMimeEpub = epubFile("book.epub", "application/octet-stream");
    expect(formatMod.detectFormatFromFile(emptyMimeEpub, epubBuf)).toBe("epub");
    expect(formatMod.detectFormatFromFile(octetMimeEpub, epubBuf)).toBe("epub");
    expect(formatMod.isSupportedFile(emptyMimeEpub)).toBe(true);
    expect(
      formatMod.isSupportedFile(new File(["plain"], "notes.txt", { type: "text/plain" })),
    ).toBe(false);
  });

  test("ingests, persists, and restores local EPUB files with empty MIME type", async () => {
    const file = epubFile("moby-dick.epub", "");
    await ingest.ingestFile(file);

    const first = await ingest.resolveDocumentSource();
    expect(first?.name).toBe("moby-dick.epub");
    expect(first?.format).toBe("epub");
    expect(first?.data.byteLength).toBe(file.size);

    const restored = await ingest.resolveDocumentSource();
    expect(restored?.name).toBe("moby-dick.epub");
    expect(restored?.format).toBe("epub");
  });

  test("rejects unsupported files cleanly", async () => {
    const bad = new File(["not a book"], "notes.txt", { type: "text/plain" });
    await expect(ingest.ingestFile(bad)).rejects.toThrow(/PDF or EPUB/i);
  });

  test("mixes PDFs and EPUBs in Recent Documents with accurate format metadata", async () => {
    await ingest.ingestFile(pdfFile("paper.pdf"));
    await ingest.resolveDocumentSource();
    await ingest.ingestFile(epubFile("novel.epub", "application/octet-stream"));
    await ingest.resolveDocumentSource();

    const recents = await ingest.listRecentDocuments();
    expect(recents.map((r) => [r.name, r.format])).toEqual([
      ["novel.epub", "epub"],
      ["paper.pdf", "pdf"],
    ]);
  });

  test("isolates per-document EPUB reading positions across multiple books", async () => {
    const keyA = ingest.documentStorageKey("book-a.epub", 1000);
    const keyB = ingest.documentStorageKey("book-b.epub", 2000);

    const posA = {
      kind: "epub" as const,
      documentName: "book-a.epub",
      documentSize: 1000,
      cfi: "epubcfi(/6/4!/4/2/1:0)",
      spineIndex: 1,
      fraction: 0.42,
      updatedAt: 100,
    };
    const posB = {
      kind: "epub" as const,
      documentName: "book-b.epub",
      documentSize: 2000,
      cfi: "epubcfi(/6/8!/4/6/1:12)",
      spineIndex: 3,
      fraction: 0.8,
      updatedAt: 200,
    };

    await ingest.saveDocumentReadingPosition(keyA, posA);
    await ingest.saveDocumentReadingPosition(keyB, posB);

    expect(await ingest.readDocumentReadingPosition(keyA)).toEqual(posA);
    expect(await ingest.readDocumentReadingPosition(keyB)).toEqual(posB);

    expect(
      readingPosition.isRestorableEpubReadingPosition(posA, "book-a.epub", 1000),
    ).toBe(true);
    expect(
      readingPosition.isRestorableEpubReadingPosition(posA, "book-b.epub", 2000),
    ).toBe(false);
    expect(
      readingPosition.isRestorableEpubReadingPosition(
        { ...posA, cfi: "" },
        "book-a.epub",
        1000,
      ),
    ).toBe(false);
  });
});
