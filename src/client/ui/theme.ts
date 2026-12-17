import { type ThemeConfig, theme } from "antd"

const light = {
  surface: "#ffffff",
  chrome: "#f4f6f8",
  line: "#dce2e8",
  text: "#202831",
  muted: "#556372",
  link: "#0d63b0",
  primary: "#1266af",
  accent: "#1366bb",
  success: "#0b796d",
  warning: "#ad5811",
  danger: "#b33331",
  active: "#e3effc",
  hover: "#eaf0f6",
}
const dark = {
  surface: "#1c2026",
  chrome: "#242930",
  line: "#353c46",
  text: "#e4e9ef",
  muted: "#a7b2bf",
  link: "#76baff",
  primary: "#1167ae",
  accent: "#64adff",
  success: "#54d5be",
  warning: "#f3b04d",
  danger: "#ff8885",
  active: "#183957",
  hover: "#303841",
}

export function palette(isDark: boolean) {
  return isDark ? dark : light
}

export function workbenchTheme(isDark: boolean): ThemeConfig {
  const color = palette(isDark)
  return {
    algorithm: [isDark ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm],
    token: {
      colorPrimary: color.primary,
      colorLink: color.link,
      colorText: color.text,
      colorTextSecondary: color.muted,
      colorBgBase: color.surface,
      colorBgContainer: color.surface,
      colorBgElevated: color.surface,
      colorBorder: color.line,
      colorBorderSecondary: color.line,
      colorError: color.danger,
      colorSuccess: color.success,
      fontFamily: 'Inter, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
      borderRadius: 5,
      fontSize: 15,
      controlHeight: 34,
      motion: false,
    },
    components: {
      Tree: {
        colorBgContainer: color.chrome,
        nodeSelectedBg: color.active,
        nodeHoverBg: color.hover,
        titleHeight: 28,
        indentSize: 14,
      },
      Table: {
        headerBg: color.chrome,
        headerColor: color.muted,
        rowSelectedBg: color.active,
        rowHoverBg: color.hover,
        cellPaddingInlineSM: 10,
        cellPaddingBlockSM: 5,
      },
      Tabs: { itemSelectedColor: color.link, itemHoverColor: color.link, inkBarColor: color.accent },
      Button: { primaryShadow: "none", defaultShadow: "none" },
      Splitter: { splitBarSize: 1 },
    },
  }
}
