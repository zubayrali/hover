import type { EpubFontFamily, EpubTypography } from "../ui/settings/config.js";

const FONT_STACKS: Record<Exclude<EpubFontFamily, "publisher">, string> = {
  serif:
    'Georgia, "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", serif',
  sans:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono:
    '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
};

/**
 * Build the stylesheet injected into every EPUB chapter iframe.
 *
 * When `fontFamily` or `textAlign` is `"publisher"`, that property is left
 * untouched so the book's own typography stays intact. In night mode,
 * text-container backgrounds are forced transparent so publisher white boxes
 * never blind the reader while images and SVGs stay visible.
 */
export function buildEpubThemeCss(
  typography: EpubTypography,
  isNightMode: boolean,
): string {
  const fontFamilyRule =
    typography.fontFamily !== "publisher"
      ? `font-family: ${FONT_STACKS[typography.fontFamily]} !important;`
      : "";

  const textAlignRule =
    typography.textAlign !== "publisher"
      ? `text-align: ${typography.textAlign} !important;`
      : "";

  const surfaceBg = isNightMode ? "#1e1e20" : "#ffffff";
  const textColor = isNightMode ? "#e5e5ea" : "#1c1c1e";
  const linkColor = isNightMode ? "#8ab4f8" : "#1a5fb4";
  const borderColor = isNightMode
    ? "rgba(255, 255, 255, 0.14)"
    : "rgba(0, 0, 0, 0.12)";
  const codeBg = isNightMode
    ? "rgba(255, 255, 255, 0.08)"
    : "rgba(0, 0, 0, 0.05)";

  const nightOverrides = isNightMode
    ? `
html, body {
  background-color: ${surfaceBg} !important;
  color: ${textColor} !important;
}
body, body p, body div, body span, body li, body dd, body dt, body blockquote,
body section, body article, body main, body header, body footer, body aside,
body h1, body h2, body h3, body h4, body h5, body h6, body td, body th {
  color: ${textColor} !important;
  background-color: transparent !important;
}
a, a * {
  color: ${linkColor} !important;
}
img, svg, figure img {
  filter: brightness(0.92);
}
`
    : `
html, body {
  background-color: ${surfaceBg};
  color: ${textColor};
}
a {
  color: ${linkColor};
}
`;

  return `
:root {
  color-scheme: ${isNightMode ? "dark" : "light"};
}
html {
  font-size: ${typography.fontSize}px !important;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
body {
  font-size: ${typography.fontSize}px !important;
  line-height: ${typography.lineHeight} !important;
  ${fontFamilyRule}
  ${textAlignRule}
  overflow-wrap: break-word;
  word-wrap: break-word;
}
p, li, dd, blockquote {
  line-height: ${typography.lineHeight} !important;
  ${fontFamilyRule}
  ${textAlignRule}
}
p {
  margin-bottom: ${typography.paragraphSpacing}em !important;
}
h1, h2, h3, h4, h5, h6 {
  ${fontFamilyRule}
  line-height: 1.3 !important;
}
img, svg, video {
  max-width: 100% !important;
  height: auto !important;
}
pre, code {
  background-color: ${codeBg};
  border-radius: 4px;
  overflow-x: auto;
}
table {
  max-width: 100% !important;
  border-collapse: collapse;
}
hr, blockquote {
  border-color: ${borderColor};
}
${nightOverrides}
`.trim();
}
