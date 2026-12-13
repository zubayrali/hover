import { describe, expect, test } from "bun:test";
import { installDomParserShim } from "../support/dom_shim.js";
import {
  computeScrollCompensation,
  computeVisibleAnchorFallback,
} from "../../src/epub/continuous_renderer.js";
import { isFootnoteLink } from "../../src/epub/iframe_bridge.js";

installDomParserShim();

describe("EPUB renderer helpers", () => {
  test("computeScrollCompensation compensates only for chapters strictly above viewport focus", () => {
    // Chapter bottom was 300px, viewport focus is 500px -> above focus, grows by +400px -> compensate +400px
    expect(computeScrollCompensation(300, 500, 400)).toBe(400);
    // Chapter above focus shrinks by -150px -> compensate -150px
    expect(computeScrollCompensation(300, 500, -150)).toBe(-150);
    // Chapter spans or sits below focus -> 0 compensation
    expect(computeScrollCompensation(600, 500, 400)).toBe(0);
    expect(computeScrollCompensation(500, 500, 400)).toBe(0);
    // Zero delta -> 0
    expect(computeScrollCompensation(200, 500, 0)).toBe(0);
  });

  test("computeVisibleAnchorFallback clamps fraction cleanly including textless/zero-height cards", () => {
    expect(computeVisibleAnchorFallback(0, 0, 0, 0)).toEqual({
      spineIndex: 0,
      fraction: 0,
    });
    expect(computeVisibleAnchorFallback(2, 100, 200, 800)).toEqual({
      spineIndex: 2,
      fraction: 0,
    });
    expect(computeVisibleAnchorFallback(2, 600, 200, 800)).toEqual({
      spineIndex: 2,
      fraction: 0.5,
    });
    expect(computeVisibleAnchorFallback(2, 2000, 200, 800)).toEqual({
      spineIndex: 2,
      fraction: 1,
    });
  });

  test("isFootnoteLink identifies EPUB 3 noterefs and footnote classes without false positives", () => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
        <body>
          <a id="a1" epub:type="noteref" href="#fn1">1</a>
          <a id="a2" role="doc-noteref" href="notes.xhtml#n2">2</a>
          <a id="a3" class="footnote-ref" href="#n3">3</a>
          <a id="a4" href="ch2.xhtml">Next Chapter</a>
        </body>
      </html>`,
      "application/xhtml+xml",
    );

    expect(isFootnoteLink(doc.getElementById("a1") as unknown as HTMLAnchorElement)).toBe(true);
    expect(isFootnoteLink(doc.getElementById("a2") as unknown as HTMLAnchorElement)).toBe(true);
    expect(isFootnoteLink(doc.getElementById("a3") as unknown as HTMLAnchorElement)).toBe(true);
    expect(isFootnoteLink(doc.getElementById("a4") as unknown as HTMLAnchorElement)).toBe(false);
  });
});
