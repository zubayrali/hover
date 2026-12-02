import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import "fake-indexeddb/auto";

type IngestModule = typeof import("../src/platform/ingest.js");
type ReadingPositionModule = typeof import("../src/viewer/reading_position_state.js");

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

describe("PDF ingest persistence", () => {
  beforeAll(async () => {
    ingest = await import("../src/platform/ingest.js");
    readingPosition = await import("../src/viewer/reading_position_state.js");
  });

  beforeEach(async () => {
    location.search = "";
    await deleteDatabase();
  });

  test("restores the last selected PDF after the pending handoff is consumed", async () => {
    const file = pdfFile("paper.pdf");
    await ingest.ingestFile(file);

    const first = await ingest.resolvePdfSource();
    expect(first?.name).toBe("paper.pdf");
    expect(first?.data.byteLength).toBe(file.size);

    const restored = await ingest.resolvePdfSource();
    expect(restored?.name).toBe("paper.pdf");
    expect(restored?.data.byteLength).toBe(file.size);
  });

  test("a newer selection replaces the restored PDF", async () => {
    await ingest.ingestFile(pdfFile("first.pdf"));
    await ingest.resolvePdfSource();

    await ingest.ingestFile(pdfFile("second.pdf"));
    const selected = await ingest.resolvePdfSource();
    expect(selected?.name).toBe("second.pdf");

    const restored = await ingest.resolvePdfSource();
    expect(restored?.name).toBe("second.pdf");
  });

  test("picker mode does not auto-restore the last selected PDF", async () => {
    await ingest.ingestFile(pdfFile("paper.pdf"));
    await ingest.resolvePdfSource();

    location.search = "?picker=1";
    expect(await ingest.resolvePdfSource()).toBeNull();
  });

  test("an intended URL takes precedence over the last selected PDF", async () => {
    await ingest.ingestFile(pdfFile("local.pdf"));
    await ingest.resolvePdfSource();

    const originalFetch = globalThis.fetch;
    const remoteBytes = new TextEncoder().encode("%PDF-1.4\n%remote\n");
    globalThis.fetch = (async () =>
      new Response(remoteBytes, { status: 200 })) as unknown as typeof fetch;
    try {
      location.search = `?url=${encodeURIComponent("https://example.com/remote.pdf")}`;
      const result = await ingest.resolvePdfSource();
      expect(result?.name).toBe("remote.pdf");
      expect(result?.url).toBe("https://example.com/remote.pdf");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("stores and reads the last reading position", async () => {
    const position = {
      documentName: "paper.pdf",
      documentSize: 1234,
      pageIndex: 7,
      fx: 0.5,
      fy: 0.25,
      scale: 1.7,
      updatedAt: 123,
    };

    await ingest.saveLastReadingPosition(position);
    expect(await ingest.readLastReadingPosition()).toEqual(position);
  });

  test("selecting another PDF clears the previous reading position", async () => {
    await ingest.saveLastReadingPosition({
      documentName: "old.pdf",
      documentSize: 1234,
      pageIndex: 7,
      fx: 0.5,
      fy: 0.25,
      scale: 1.7,
      updatedAt: 123,
    });

    await ingest.ingestFile(pdfFile("new.pdf"));
    expect(await ingest.readLastReadingPosition()).toBeNull();
  });

  test("reading positions only restore for the matching document", () => {
    const position = {
      documentName: "paper.pdf",
      documentSize: 1234,
      pageIndex: 7,
      fx: 0.5,
      fy: 0.25,
      scale: 1.7,
      updatedAt: 123,
    };

    expect(
      readingPosition.isRestorableReadingPosition(
        position,
        "paper.pdf",
        1234,
      ),
    ).toBe(true);
    expect(
      readingPosition.isRestorableReadingPosition(
        position,
        "other.pdf",
        1234,
      ),
    ).toBe(false);
    expect(
      readingPosition.isRestorableReadingPosition(
        position,
        "paper.pdf",
        4321,
      ),
    ).toBe(false);
    expect(
      readingPosition.isRestorableReadingPosition(
        { ...position, scale: Number.NaN },
        "paper.pdf",
        1234,
      ),
    ).toBe(false);
  });

  test("keeps recent PDFs reopenable", async () => {
    await ingest.ingestFile(pdfFile("first.pdf"));
    await ingest.resolvePdfSource();
    await ingest.ingestFile(pdfFile("second.pdf"));
    await ingest.resolvePdfSource();

    const recents = await ingest.listRecentDocuments();
    expect(recents.map((item) => item.name)).toEqual([
      "second.pdf",
      "first.pdf",
    ]);

    const first = recents.find((item) => item.name === "first.pdf");
    await ingest.openRecentDocument(first.id);

    const selected = await ingest.resolvePdfSource();
    expect(selected?.name).toBe("first.pdf");
    const restored = await ingest.resolvePdfSource();
    expect(restored?.name).toBe("first.pdf");
  });

  test("caps recent PDF history at five entries", async () => {
    for (let index = 0; index < 6; index++) {
      await ingest.ingestFile(pdfFile(`paper-${index}.pdf`));
    }

    const recents = await ingest.listRecentDocuments();
    expect(recents).toHaveLength(5);
    expect(recents[0].name).toBe("paper-5.pdf");
    expect(recents.some((item) => item.name === "paper-0.pdf")).toBe(false);
  });

  test("remembers URL-opened PDFs as link entries", async () => {
    await ingest.rememberOpenedDocument({
      data: new ArrayBuffer(12),
      name: "remote.pdf",
      url: "https://example.com/remote.pdf",
    });

    const recents = await ingest.listRecentDocuments();
    expect(recents[0]).toMatchObject({
      name: "remote.pdf",
      url: "https://example.com/remote.pdf",
      hasData: false,
    });
  });

  test("returns null when no PDF was ever selected", async () => {
    expect(await ingest.resolvePdfSource()).toBeNull();
  });
});
