import { beforeAll, describe, expect, test } from "bun:test";
import { installDomParserShim } from "../support/dom_shim.js";
import { buildMinimalEpub } from "../support/epub_fixture.js";

installDomParserShim();

describe("EpubLocationMap and EpubDocumentModel", () => {
  let EpubLocationMap: typeof import("../../src/epub/location_map.js").EpubLocationMap;
  let EpubDocumentModel: typeof import("../../src/epub/document.js").EpubDocumentModel;

  beforeAll(async () => {
    ({ EpubLocationMap } = await import("../../src/epub/location_map.js"));
    ({ EpubDocumentModel } = await import("../../src/epub/document.js"));
  });

  test("EpubLocationMap maps locations and progress cleanly including zero-byte sections", () => {
    const map = new EpubLocationMap([0, 3000, 1500], 1500);
    // Section 0 gets min weight 1, section 1 gets 2, section 2 gets 1 -> total 4
    expect(map.totalLocations).toBe(4);
    expect(map.locationFor(0, 0)).toBe(1);
    expect(map.locationFor(1, 0)).toBe(2);
    expect(map.locationFor(2, 1)).toBe(4);
    expect(map.progressFor(0, 0)).toBe(0);
    expect(map.progressFor(2, 1)).toBe(1);

    const pos = map.positionForLocation(3);
    expect(pos.spineIndex).toBe(1);
    expect(pos.fraction).toBeGreaterThanOrEqual(0);
    expect(pos.fraction).toBeLessThanOrEqual(1);

    // Out-of-bounds inputs clamp safely without NaN
    expect(map.locationFor(-1, -5)).toBe(1);
    expect(map.locationFor(99, 5)).toBe(4);
    expect(map.positionForLocation(999).spineIndex).toBe(2);
  });

  test("loads an EPUB 3 book with metadata, nested NAV TOC, and location mapping", async () => {
    const epub = buildMinimalEpub({
      version: 3,
      title: "Deep Work Test",
      author: "Cal Example",
      publisher: "Test House",
      chapters: [
        {
          id: "c1",
          title: "Part One",
          href: "chapter%201.xhtml",
          bodyHtml: '<h1 id="s1">Part One</h1><p>Alpha content.</p><h2 id="s2">Sub</h2><p>Beta.</p>',
          children: [{ title: "Subsection", href: "chapter%201.xhtml#s2" }],
        },
        {
          id: "c2",
          title: "Part Two",
          href: "c2.xhtml",
          bodyHtml: "<h1>Part Two</h1><p>Gamma content.</p>",
        },
      ],
    });

    const model = new EpubDocumentModel();
    await model.load(epub, undefined, { name: "deep.epub", url: null });

    expect(model.kind).toBe("epub");
    expect(model.isFixedLayout).toBe(false);
    expect(model.spineCount).toBe(2);
    expect(model.numPages).toBeGreaterThanOrEqual(2);
    expect(await model.getDocumentTitle()).toBe("Deep Work Test");

    const meta = await model.getDisplayMetadata();
    expect(meta.Title).toBe("Deep Work Test");
    expect(meta.Author).toBe("Cal Example");
    expect(meta.Publisher).toBe("Test House");

    expect(model.outline.length).toBe(2);
    expect(model.outline[0].title).toBe("Part One");
    expect(model.outline[0].spineIndex).toBe(0);
    expect(model.outline[0].children[0].title).toBe("Subsection");
    expect(model.outline[0].children[0].fragment).toBe("s2");

    await model.close();
  });

  test("loads an EPUB 2 NCX-only book and a TOC-less book cleanly", async () => {
    const epub2 = buildMinimalEpub({
      version: 2,
      title: "Classic Novel",
      author: "Old Author",
    });
    const m2 = new EpubDocumentModel();
    await m2.load(epub2, undefined, { name: "classic.epub", url: null });
    expect(m2.outline.length).toBe(2);
    expect(m2.outline[0].title).toBe("Chapter 1");
    await m2.close();

    const noToc = buildMinimalEpub({
      version: 3,
      title: "Cover Only",
      includeToc: false,
      prePaginated: true,
    });
    const m3 = new EpubDocumentModel();
    await m3.load(noToc, undefined, { name: "fxl.epub", url: null });
    expect(m3.isFixedLayout).toBe(true);
    expect(m3.outline.length).toBe(0);
    expect(m3.numPages).toBeGreaterThanOrEqual(2);
    await m3.close();
  });

  test("sanitizes chapter scripts on load and revokes tracked blob URLs on close", async () => {
    const epub = buildMinimalEpub({
      version: 3,
      chapters: [
        {
          id: "c1",
          title: "Unsafe",
          bodyHtml: '<p onclick="evil()">Hello</p><script>alert(1)</script>',
        },
      ],
    });

    const revoked: string[] = [];
    const origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
      origRevoke.call(URL, url);
    };

    try {
      const model = new EpubDocumentModel();
      await model.load(epub, undefined, { name: "unsafe.epub", url: null });
      const loaded = await model.loadSectionUrl(0);
      expect(loaded.startsWith("blob:")).toBe(true);
      const html = await (await fetch(loaded)).text();
      expect(html).not.toMatch(/<script\b/i);
      expect(html).not.toMatch(/\bonclick\s*=/i);
      expect(html).toContain("Hello");

      await model.close();
      expect(revoked.length).toBeGreaterThan(0);
    } finally {
      URL.revokeObjectURL = origRevoke;
    }
  });
});
