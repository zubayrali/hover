/**
 * Zero-dependency programmatic EPUB 2 & EPUB 3 ZIP builder for tests.
 *
 * Uses ZIP STORE (method 0) with valid CRC-32 checksums so both standard ZIP
 * readers (including foliate-js's zip.js) and magic-byte sniffers parse the
 * resulting ArrayBuffer identically to real `.epub` files.
 */

export interface EpubFixtureChapter {
  id: string;
  title: string;
  /** Path relative to OEBPS/ (defaults to `${id}.xhtml`). */
  href?: string;
  bodyHtml: string;
  children?: Array<{ title: string; href: string }>;
}

export interface EpubFixtureOptions {
  version?: 2 | 3;
  title?: string;
  author?: string;
  publisher?: string;
  language?: string;
  description?: string;
  identifier?: string;
  chapters?: EpubFixtureChapter[];
  includeToc?: boolean;
  prePaginated?: boolean;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function encodeUtf8(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

export function buildZip(
  entries: Array<{ name: string; data: Uint8Array | string }>,
): ArrayBuffer {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encodeUtf8(entry.name);
    const dataBytes =
      typeof entry.data === "string" ? encodeUtf8(entry.data) : entry.data;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const local = new Uint8Array(30 + nameBytes.length + size);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(eocd, cursor);
  return out.buffer;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildMinimalEpub(options: EpubFixtureOptions = {}): ArrayBuffer {
  const version = options.version ?? 3;
  const title = options.title ?? "Sample EPUB Book";
  const author = options.author ?? "Jane Doe";
  const publisher = options.publisher ?? "Hover Test Press";
  const language = options.language ?? "en";
  const description = options.description ?? "A sample EPUB fixture for tests.";
  const identifier = options.identifier ?? "urn:uuid:11111111-2222-3333-4444-555555555555";
  const includeToc = options.includeToc ?? true;
  const prePaginated = options.prePaginated ?? false;

  const chapters: EpubFixtureChapter[] = options.chapters ?? [
    {
      id: "ch1",
      title: "Chapter 1",
      href: "ch1.xhtml",
      bodyHtml:
        '<h1 id="top">Chapter 1</h1><p>First paragraph of the sample EPUB book with searchable text.</p>',
    },
    {
      id: "ch2",
      title: "Chapter 2",
      href: "ch2.xhtml",
      bodyHtml:
        '<h1 id="c2">Chapter 2</h1><p>Second chapter content mentioning quantum mechanics and footnotes.</p>',
    },
  ];

  const entries: Array<{ name: string; data: Uint8Array | string }> = [
    { name: "mimetype", data: "application/epub+zip" },
    {
      name: "META-INF/container.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    },
  ];

  const manifestItems: string[] = [];
  const spineItems: string[] = [];

  for (const ch of chapters) {
    const href = ch.href ?? `${ch.id}.xhtml`;
    manifestItems.push(
      `    <item id="${escapeXml(ch.id)}" href="${escapeXml(href)}" media-type="application/xhtml+xml"/>`,
    );
    spineItems.push(`    <itemref idref="${escapeXml(ch.id)}"/>`);
    entries.push({
      name: `OEBPS/${href}`,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeXml(language)}">
<head><title>${escapeXml(ch.title)}</title></head>
<body>${ch.bodyHtml}</body>
</html>`,
    });
  }

  let spineTocAttr = "";
  if (includeToc && version === 3) {
    manifestItems.push(
      `    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    );
    const navItems = chapters
      .map((ch) => {
        const href = ch.href ?? `${ch.id}.xhtml`;
        const nested = ch.children?.length
          ? `<ol>${ch.children
              .map(
                (child) =>
                  `<li><a href="${escapeXml(child.href)}">${escapeXml(child.title)}</a></li>`,
              )
              .join("")}</ol>`
          : "";
        return `<li><a href="${escapeXml(href)}">${escapeXml(ch.title)}</a>${nested}</li>`;
      })
      .join("\n        ");
    entries.push({
      name: "OEBPS/nav.xhtml",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Contents</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Table of Contents</h1>
    <ol>
        ${navItems}
    </ol>
  </nav>
</body>
</html>`,
    });
  } else if (includeToc && version === 2) {
    spineTocAttr = ' toc="ncx"';
    manifestItems.push(
      `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    );
    let playOrder = 1;
    const navPoints = chapters
      .map((ch) => {
        const href = ch.href ?? `${ch.id}.xhtml`;
        const id = `np-${playOrder++}`;
        const childPoints = (ch.children ?? [])
          .map((child) => {
            const cid = `np-${playOrder++}`;
            return `<navPoint id="${cid}"><navLabel><text>${escapeXml(child.title)}</text></navLabel><content src="${escapeXml(child.href)}"/></navPoint>`;
          })
          .join("");
        return `<navPoint id="${id}"><navLabel><text>${escapeXml(ch.title)}</text></navLabel><content src="${escapeXml(href)}"/>${childPoints}</navPoint>`;
      })
      .join("\n    ");
    entries.push({
      name: "OEBPS/toc.ncx",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(identifier)}"/></head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
    ${navPoints}
  </navMap>
</ncx>`,
    });
  }

  const fxlMeta = prePaginated
    ? `\n    <meta property="rendition:layout">pre-paginated</meta>`
    : "";
  const opfVersion = version === 3 ? "3.0" : "2.0";

  entries.push({
    name: "OEBPS/content.opf",
    data: `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="${opfVersion}" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(identifier)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:publisher>${escapeXml(publisher)}</dc:publisher>
    <dc:language>${escapeXml(language)}</dc:language>
    <dc:description>${escapeXml(description)}</dc:description>${fxlMeta}
  </metadata>
  <manifest>
${manifestItems.join("\n")}
  </manifest>
  <spine${spineTocAttr}>
${spineItems.join("\n")}
  </spine>
</package>`,
  });

  return buildZip(entries);
}
