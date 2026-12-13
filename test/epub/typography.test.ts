import { describe, expect, test } from "bun:test";
import { normalizeEpubTypography } from "../../src/ui/settings/config.js";
import { sanitizeChapterMarkup } from "../../src/epub/sanitize.js";
import { buildEpubThemeCss } from "../../src/epub/theme_css.js";

describe("EPUB typography normalization, CSS generation, and chapter sanitization", () => {
  test("clamps out-of-range typography settings and falls back invalid enum values", () => {
    const clampedLow = normalizeEpubTypography({
      fontSize: 4,
      lineHeight: 0.5,
      pageWidth: 100,
      margin: -20,
      paragraphSpacing: -1,
      fontFamily: "comic-sans" as any,
      textAlign: "center" as any,
      flow: "weird" as any,
    });
    expect(clampedLow).toEqual({
      fontSize: 12,
      fontFamily: "publisher",
      lineHeight: 1.2,
      pageWidth: 520,
      margin: 16,
      paragraphSpacing: 0,
      textAlign: "publisher",
      flow: "continuous",
    });

    const clampedHigh = normalizeEpubTypography({
      fontSize: 99,
      lineHeight: 5,
      pageWidth: 4000,
      margin: 300,
      paragraphSpacing: 10,
      fontFamily: "serif",
      textAlign: "justify",
      flow: "paginated-spread",
    });
    expect(clampedHigh).toEqual({
      fontSize: 36,
      fontFamily: "serif",
      lineHeight: 2.2,
      pageWidth: 1100,
      margin: 96,
      paragraphSpacing: 2,
      textAlign: "justify",
      flow: "paginated-spread",
    });
  });

  test("generates day and night theme CSS with typography and publisher overrides", () => {
    const base = normalizeEpubTypography({
      fontSize: 20,
      fontFamily: "publisher",
      lineHeight: 1.8,
      paragraphSpacing: 1,
      textAlign: "publisher",
    });
    const dayCss = buildEpubThemeCss(base, false);
    expect(dayCss).toContain("font-size: 20px");
    expect(dayCss).toContain("line-height: 1.8");
    expect(dayCss).toContain("margin-bottom: 1em");
    expect(dayCss).not.toContain("font-family:");
    expect(dayCss).not.toContain("text-align:");

    const serifNight = normalizeEpubTypography({
      fontSize: 18,
      fontFamily: "serif",
      textAlign: "justify",
    });
    const nightCss = buildEpubThemeCss(serifNight, true);
    expect(nightCss).toContain("font-family:");
    expect(nightCss).toContain("text-align: justify");
    expect(nightCss).toContain("#1e1e20");
    expect(nightCss).toContain("#e5e5ea");
    expect(nightCss).toContain("#8ab4f8");
    expect(nightCss).toContain("background-color: transparent !important");
    expect(nightCss).toContain("brightness(0.92)");
  });

  test("sanitizes scripts, inline event handlers, and javascript: URLs while preserving valid XHTML/SVG/MathML", () => {
    const dirty = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <script>alert("xss")</script>
  <SCRIPT src="evil.js"></SCRIPT>
  <p OnClick="steal()" class="lead">Safe paragraph</p>
  <a href="javascript:alert(1)">Bad link</a>
  <a href="ch2.xhtml#sec1">Good link</a>
  <img src="cover.png" onerror='hack()' alt="Cover" />
  <svg viewBox="0 0 10 10" onload="evil()"><path d="M0 0 L10 10"/></svg>
  <math><mi>x</mi><mo>=</mo><mn>1</mn></math>
</body>
</html>`;

    const clean = sanitizeChapterMarkup(dirty);
    expect(clean).not.toMatch(/<script\b/i);
    expect(clean).not.toContain('alert("xss")');
    expect(clean).not.toMatch(/\bonclick\s*=/i);
    expect(clean).not.toMatch(/\bonerror\s*=/i);
    expect(clean).not.toMatch(/\bonload\s*=/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).toContain('class="lead"');
    expect(clean).toContain("Safe paragraph");
    expect(clean).toContain('href="ch2.xhtml#sec1"');
    expect(clean).toContain('src="cover.png"');
    expect(clean).toContain('<path d="M0 0 L10 10"/>');
    expect(clean).toContain("<math><mi>x</mi><mo>=</mo><mn>1</mn></math>");
  });
});
