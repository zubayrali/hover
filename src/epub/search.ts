/**
 * Full-book and chapter-ranged search index for EPUB documents, plus DOM Range
 * resolution for highlighting matches inside mounted chapter iframes.
 */

export interface EpubSearchMatch {
  id: string;
  spineIndex: number;
  /** 1-based virtual location for SearchBar range & counter parity. */
  pageNumber: number;
  query: string;
  /** 0-based index of this match within its spine section. */
  matchIndexInSection: number;
  charOffset: number;
  charLength: number;
  snippet: string;
}

export interface EpubIndexedSection {
  spineIndex: number;
  pageNumber: number;
  text: string;
}

interface NormalizedSection {
  spineIndex: number;
  pageNumber: number;
  normalized: string;
  lower: string;
}

function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

export class EpubSearchIndex {
  #sections: NormalizedSection[] = [];

  build(sections: EpubIndexedSection[]): void {
    this.#sections = sections.map((sec) => {
      const normalized = normalizeWhitespace(sec.text);
      return {
        spineIndex: sec.spineIndex,
        pageNumber: sec.pageNumber,
        normalized,
        lower: normalized.toLowerCase(),
      };
    });
  }

  clear(): void {
    this.#sections = [];
  }

  search(
    query: string,
    range?: { fromPage?: number; toPage?: number },
  ): EpubSearchMatch[] {
    const cleanQuery = normalizeWhitespace(query);
    if (!cleanQuery) return [];
    const needle = cleanQuery.toLowerCase();
    const fromPage = range?.fromPage ?? 1;
    const toPage = range?.toPage ?? Number.MAX_SAFE_INTEGER;

    const matches: EpubSearchMatch[] = [];
    let globalId = 0;

    for (const sec of this.#sections) {
      if (sec.pageNumber < fromPage || sec.pageNumber > toPage) continue;
      let start = 0;
      let matchIdx = 0;
      while (start <= sec.lower.length - needle.length) {
        const found = sec.lower.indexOf(needle, start);
        if (found === -1) break;
        const snippetStart = Math.max(0, found - 40);
        const snippetEnd = Math.min(
          sec.normalized.length,
          found + needle.length + 40,
        );
        matches.push({
          id: `epub-match-${globalId++}`,
          spineIndex: sec.spineIndex,
          pageNumber: sec.pageNumber,
          query: cleanQuery,
          matchIndexInSection: matchIdx++,
          charOffset: found,
          charLength: needle.length,
          snippet: sec.normalized.slice(snippetStart, snippetEnd),
        });
        start = found + Math.max(1, needle.length);
      }
    }

    return matches;
  }
}

/**
 * Resolve the N-th case-insensitive, whitespace-normalized occurrence of
 * `query` inside a live chapter `Document` to a DOM `Range`.
 */
export function findTextRangeInDocument(
  doc: Document,
  query: string,
  matchIndexInSection: number,
): Range | null {
  const body = doc.body;
  if (!body) return null;
  const needle = normalizeWhitespace(query).toLowerCase();
  if (!needle) return null;

  const showText =
    typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
  const walker = doc.createTreeWalker(body, showText);
  const chars: Array<{ node: Text; offset: number; ch: string }> = [];
  let prevWasSpace = true;

  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const value = node.nodeValue ?? "";
    for (let i = 0; i < value.length; i++) {
      const raw = value[i];
      const isWs = /\s/.test(raw);
      if (isWs) {
        if (prevWasSpace) continue;
        prevWasSpace = true;
        chars.push({ node, offset: i, ch: " " });
      } else {
        prevWasSpace = false;
        chars.push({ node, offset: i, ch: raw.toLowerCase() });
      }
    }
  }

  const flat = chars.map((c) => c.ch).join("");
  let start = 0;
  let seen = 0;
  while (start <= flat.length - needle.length) {
    const idx = flat.indexOf(needle, start);
    if (idx === -1) return null;
    if (seen === matchIndexInSection) {
      const first = chars[idx];
      const last = chars[idx + needle.length - 1];
      if (!first || !last) return null;
      const range = doc.createRange();
      range.setStart(first.node, first.offset);
      range.setEnd(last.node, last.offset + 1);
      return range;
    }
    seen++;
    start = idx + Math.max(1, needle.length);
  }
  return null;
}

/**
 * Extract readable plain text from an EPUB chapter Document or XHTML string.
 */
export function extractPlainTextFromMarkup(markup: string): string {
  return markup
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}
