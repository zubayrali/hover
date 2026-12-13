import { beforeAll, describe, expect, test } from "bun:test";
import { installDomParserShim } from "../support/dom_shim.js";
import { buildMinimalEpub } from "../support/epub_fixture.js";

installDomParserShim();

describe("EpubSearchIndex and EpubDocumentModel.search", () => {
  let EpubSearchIndex: typeof import("../../src/epub/search.js").EpubSearchIndex;
  let EpubDocumentModel: typeof import("../../src/epub/document.js").EpubDocumentModel;

  beforeAll(async () => {
    ({ EpubSearchIndex } = await import("../../src/epub/search.js"));
    ({ EpubDocumentModel } = await import("../../src/epub/document.js"));
  });

  test("finds case-insensitive and whitespace-normalized matches across chapters with range filtering", () => {
    const idx = new EpubSearchIndex();
    idx.build([
      {
        spineIndex: 0,
        pageNumber: 1,
        text: "Alpha   quantum\nmechanics intro and Quantum field theory.",
      },
      {
        spineIndex: 1,
        pageNumber: 5,
        text: "Beta chapter discussing QUANTUM computing in detail.",
      },
      {
        spineIndex: 2,
        pageNumber: 10,
        text: "Gamma epilogue with no matching word.",
      },
    ]);

    expect(idx.search("")).toEqual([]);
    expect(idx.search("   ")).toEqual([]);

    const all = idx.search("quantum");
    expect(all).toHaveLength(3);
    expect(all.map((m) => [m.spineIndex, m.matchIndexInSection, m.pageNumber])).toEqual([
      [0, 0, 1],
      [0, 1, 1],
      [1, 0, 5],
    ]);

    const phrase = idx.search("quantum mechanics");
    expect(phrase).toHaveLength(1);
    expect(phrase[0].snippet.toLowerCase()).toContain("quantum mechanics");

    const ranged = idx.search("quantum", { fromPage: 4, toPage: 8 });
    expect(ranged).toHaveLength(1);
    expect(ranged[0].spineIndex).toBe(1);
  });

  test("indexes and searches a full EPUB document after buildIndex()", async () => {
    const epub = buildMinimalEpub({
      version: 3,
      chapters: [
        {
          id: "c1",
          title: "One",
          bodyHtml: "<p>The quick brown fox jumps over the lazy dog.</p>",
        },
        {
          id: "c2",
          title: "Two",
          bodyHtml: "<p>Another QUICK brown fox appears in chapter two.</p>",
        },
      ],
    });

    const model = new EpubDocumentModel();
    await model.load(epub, undefined, { name: "fox.epub", url: null });
    await model.buildIndex();

    const hits = model.search("quick brown fox");
    expect(hits).toHaveLength(2);
    expect(hits[0].spineIndex).toBe(0);
    expect(hits[1].spineIndex).toBe(1);
    await model.close();
  });
});
