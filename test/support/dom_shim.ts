import { DOMParser as LinkedomDOMParser } from "linkedom";

function collectNamespaces(node: any): Map<string | null, string> {
  const map = new Map<string | null, string>();
  let cur = node?.documentElement ?? node;
  while (cur) {
    if (cur.attributes) {
      for (const attr of Array.from(cur.attributes) as any[]) {
        if (attr.name === "xmlns" && !map.has(null)) {
          map.set(null, attr.value);
        } else if (attr.name.startsWith("xmlns:")) {
          const prefix = attr.name.slice(6);
          if (!map.has(prefix)) map.set(prefix, attr.value);
        }
      }
    }
    cur = cur.parentElement ?? (cur.parentNode?.nodeType === 1 ? cur.parentNode : null);
  }
  return map;
}

function splitTag(tagName: string): { prefix: string | null; local: string } {
  const idx = tagName.indexOf(":");
  if (idx === -1) return { prefix: null, local: tagName };
  return { prefix: tagName.slice(0, idx), local: tagName.slice(idx + 1) };
}

function walkElements(root: any, out: any[] = []): any[] {
  const start = root.documentElement ? [root.documentElement] : Array.from(root.children ?? []);
  for (const el of start) {
    out.push(el);
    if (el.children?.length) {
      for (const child of Array.from(el.children)) {
        walkElements({ children: [child] }, out);
      }
    }
  }
  return out;
}

function getElementsByTagNameNSHelper(root: any, ns: string | null, localName: string) {
  const all = walkElements(root);
  return all.filter((el) => {
    const { prefix, local } = splitTag(String(el.tagName || ""));
    if (localName !== "*" && local.toLowerCase() !== localName.toLowerCase()) {
      return false;
    }
    if (!ns || ns === "*") return true;
    const resolved = collectNamespaces(el).get(prefix);
    return resolved === ns;
  });
}

function patchElement(el: any) {
  const { prefix, local } = splitTag(String(el.tagName || ""));
  const ns = collectNamespaces(el).get(prefix) ?? el.namespaceURI ?? null;
  Object.defineProperty(el, "namespaceURI", {
    value: ns,
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(el, "localName", {
    value: local,
    configurable: true,
    enumerable: true,
  });
  el.getAttributeNS = function (attrNs: string | null, attrLocal: string) {
    if (!attrNs) return this.getAttribute(attrLocal);
    const map = collectNamespaces(this);
    for (const [p, uri] of map) {
      if (uri === attrNs && p) {
        const val = this.getAttribute(`${p}:${attrLocal}`);
        if (val !== null) return val;
      }
    }
    return this.getAttribute(attrLocal);
  };
  el.getElementsByTagNameNS = function (tagNs: string | null, tagLocal: string) {
    return getElementsByTagNameNSHelper(this, tagNs, tagLocal);
  };
  for (const child of Array.from(el.children ?? [])) {
    patchElement(child);
  }
}

function patchDocument(doc: any) {
  if (!doc) return doc;
  doc.lookupNamespaceURI = function (prefix: string | null) {
    return collectNamespaces(this).get(prefix ?? null) ?? null;
  };
  doc.lookupPrefix = function (ns: string) {
    for (const [prefix, uri] of collectNamespaces(this)) {
      if (prefix !== null && uri === ns) return prefix;
    }
    return null;
  };
  doc.getElementsByTagNameNS = function (ns: string | null, localName: string) {
    return getElementsByTagNameNSHelper(this, ns, localName);
  };
  const origQsa = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = function (selector: string) {
    if (selector.includes("*|")) {
      const m = selector.match(/\[\*\|([\w-]+)\]/);
      if (m) {
        const attrName = m[1];
        return walkElements(this).filter((el) =>
          Array.from(el.attributes ?? []).some(
            (a: any) =>
              a.name === attrName || a.name.endsWith(`:${attrName}`),
          ),
        );
      }
    }
    return origQsa(selector);
  };
  if (doc.documentElement) {
    patchElement(doc.documentElement);
  }
  return doc;
}

export function installDomParserShim() {
  if (typeof globalThis.DOMParser === "undefined") {
    (globalThis as any).DOMParser = class {
      #inner = new LinkedomDOMParser();
      parseFromString(str: string, mimeType: string) {
        const doc = this.#inner.parseFromString(str, mimeType as any);
        return patchDocument(doc);
      }
    };
  }
  if (typeof globalThis.XMLSerializer === "undefined") {
    (globalThis as any).XMLSerializer = class {
      serializeToString(node: { toString(): string }): string {
        return node.toString();
      }
    };
  }
  if (typeof (globalThis as any).ProcessingInstruction === "undefined") {
    (globalThis as any).ProcessingInstruction = class ProcessingInstruction {};
  }
}
