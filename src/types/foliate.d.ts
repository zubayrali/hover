declare module "foliate-js/view.js" {
  export interface FoliateTocItem {
    label: string;
    href?: string;
    subitems?: FoliateTocItem[] | null;
  }

  export interface FoliateSection {
    id: string;
    linear?: string;
    size: number;
    load: () => Promise<string>;
    unload: () => void;
    createDocument: () => Promise<Document>;
    resolveHref?: (href: string) => string;
  }

  export interface FoliateMetadata {
    title?: string | Record<string, string>;
    author?: string | Array<string | { name?: string | Record<string, string> }> | { name?: string | Record<string, string> };
    publisher?: string | { name?: string | Record<string, string> };
    language?: string | string[];
    identifier?: string;
    description?: string;
    published?: string;
  }

  export interface FoliateBook {
    sections: FoliateSection[];
    toc?: FoliateTocItem[];
    metadata?: FoliateMetadata;
    rendition?: {
      layout?: string;
      spread?: string;
      orientation?: string;
    };
    dir?: string;
    resolveHref: (
      href: string,
    ) => { index: number; anchor: (doc: Document) => Element | Range | null } | null;
    resolveCFI?: (
      cfi: string,
    ) => { index: number; anchor: (doc: Document) => Element | Range | null } | null;
    getCFI?: (index: number, range: Range) => string;
    splitTOCHref?: (href: string) => [string, string | undefined];
    getTOCFragment?: (doc: Document, id: string) => Element | null;
    isExternal?: (uri: string) => boolean;
    getCover?: () => Promise<Blob | null>;
    destroy?: () => void;
    transformTarget?: EventTarget;
  }

  export function makeBook(file: File | Blob | string): Promise<FoliateBook>;
}

declare module "foliate-js/epub.js" {
  import type { FoliateBook } from "foliate-js/view.js";

  export interface EpubLoader {
    entries?: unknown[];
    loadText: (name: string) => Promise<string | null>;
    loadBlob: (name: string, type?: string) => Promise<Blob | null>;
    getSize: (name: string) => number;
  }

  export class EPUB {
    constructor(loader: EpubLoader);
    init(): Promise<FoliateBook>;
  }
}

declare module "foliate-js/epubcfi.js" {
  export function fromRange(range: Range): string;
  export function fromElement(el: Element): string;
  export function toRange(doc: Document, cfi: string): Range | null;
  export function toElement(doc: Document, cfi: string): Element | null;
  export function joinIndir(...parts: string[]): string;
  export function parse(cfi: string): unknown;
  export function compare(a: string, b: string): number;
  export const fake: {
    fromIndex: (index: number) => string;
    toIndex: (parts: unknown) => number;
  };
}

declare module "foliate-js/overlayer.js" {
  export interface OverlayerRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  }

  export type OverlayerDrawFn = (
    rects: OverlayerRect[],
    options?: Record<string, any>,
  ) => SVGElement;

  export class Overlayer {
    constructor(doc: Document);
    readonly element: SVGSVGElement;
    add(
      key: string,
      range: Range | ((root: Node) => Range),
      draw: OverlayerDrawFn,
      options?: Record<string, any>,
    ): void;
    remove(key: string): void;
    redraw(): void;
    hitTest(point: { x: number; y: number }): [string, Range] | [];
    static highlight(
      rects: OverlayerRect[],
      options?: { color?: string; padding?: number },
    ): SVGElement;
    static underline(
      rects: OverlayerRect[],
      options?: {
        color?: string;
        width?: number;
        padding?: number;
        writingMode?: string;
      },
    ): SVGElement;
    static outline(
      rects: OverlayerRect[],
      options?: {
        color?: string;
        width?: number;
        padding?: number;
        radius?: number;
      },
    ): SVGElement;
  }
}

declare module "foliate-js/paginator.js" {
  import type { FoliateBook } from "foliate-js/view.js";

  export class Paginator extends HTMLElement {
    open(book: FoliateBook): void;
    goTo(target: {
      index: number;
      anchor?: number | ((doc: Document) => Element | Range | null);
    }): Promise<void>;
    next(distance?: number): Promise<void>;
    prev(distance?: number): Promise<void>;
    scrollToAnchor(anchor: number | Range | Element, select?: boolean): void;
    setStyles(styles: string): void;
    getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }>;
    destroy(): void;
    readonly size: number;
    readonly viewSize: number;
    readonly start: number;
    readonly end: number;
    readonly page: number;
    readonly pages: number;
    readonly scrolled: boolean;
  }
}

declare module "foliate-js/fixed-layout.js" {
  import type { FoliateBook } from "foliate-js/view.js";

  export class FixedLayout extends HTMLElement {
    open(book: FoliateBook): void;
    goTo(target: {
      index: number;
      anchor?: number | ((doc: Document) => Element | Range | null);
    }): Promise<void>;
    next(): Promise<void>;
    prev(): Promise<void>;
    getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }>;
    destroy(): void;
  }
}
