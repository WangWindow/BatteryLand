import { palette } from "../ui/theme"

const symbols = ["circle", "diamond", "triangle", "rect", "roundRect", "pin"]
const glyphs = ["●", "◆", "▲", "■", "▰", "▼"]

export function seriesStyle(index: number, dark: boolean) {
  const theme = palette(dark)
  const colors = dark
    ? [theme.accent, theme.success, "#ffaf61", "#cd9aff", "#ff858a", "#c9d666"]
    : [theme.accent, theme.success, "#bc540c", "#8054bf", "#c2325a", "#747b00"]
  return {
    color: colors[index % colors.length] ?? theme.accent,
    symbol: symbols[index % symbols.length] ?? "circle",
    glyph: glyphs[index % glyphs.length],
  }
}
