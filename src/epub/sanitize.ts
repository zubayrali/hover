/**
 * Defense-in-depth sanitizer for EPUB chapter markup and live Documents.
 *
 * Extension MV3 CSP (`script-src 'self'`) already blocks inline script
 * execution, and this sanitizer removes `<script>`, embedded executable
 * tags, inline `on*` event attributes, and `javascript:`/`vbscript:` URLs
 * before chapters are mounted.
 */

const BLOCKED_TAGS = ["script", "object", "embed", "applet"];
const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "formaction"]);
const DANGEROUS_URL_RE = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i;

export function sanitizeChapterDocument(doc: Document): void {
  for (const tag of BLOCKED_TAGS) {
    const nodes = doc.querySelectorAll(tag);
    for (const node of nodes) {
      node.remove();
    }
  }

  const all = doc.querySelectorAll("*");
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      const nameLower = attr.name.toLowerCase();
      if (nameLower.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRS.has(nameLower) && DANGEROUS_URL_RE.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
}

/**
 * Pure string-level sanitizer that works identically in Bun/Node tests and
 * browser contexts while preserving valid XHTML, SVG, and MathML.
 */
export function sanitizeChapterMarkup(markup: string): string {
  let out = markup;
  // Strip blocked element pairs and self-closing variants.
  for (const tag of BLOCKED_TAGS) {
    out = out.replace(
      new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi"),
      "",
    );
    out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), "");
  }

  // Strip inline on* attributes and dangerous URL attributes inside opening tags.
  out = out.replace(/<([a-zA-Z][\w:-]*)(\s[^>]*?)(\/?)>/g, (match, tagName, attrs, selfClose) => {
    let cleaned = attrs as string;
    // Remove on*="..." / on*='...' / on*=unquoted
    cleaned = cleaned.replace(
      /\s+on[a-zA-Z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
      "",
    );
    // Neutralize javascript:/vbscript: in URL attributes
    cleaned = cleaned.replace(
      /\s+(href|src|xlink:href|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
      (attrMatch, attrName, dqVal, sqVal) => {
        const val = dqVal ?? sqVal ?? "";
        if (DANGEROUS_URL_RE.test(val)) return "";
        return attrMatch;
      },
    );
    return `<${tagName}${cleaned}${selfClose}>`;
  });

  return out;
}
