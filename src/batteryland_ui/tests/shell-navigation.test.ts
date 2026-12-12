import { describe, expect, it } from "vitest"
import { nav, navActive } from "../src/app/shell"

function pages(group: string): string[] {
  return nav.find((item) => item.label === group)?.pages.map((page) => page.name) ?? []
}

describe("sidebar groups", () => {
  it("keeps the four group names and the data pages in reading order", () => {
    expect(nav.map((group) => group.label)).toEqual(["数据", "实验", "分析", "系统"])
    expect(pages("数据")).toEqual(["电池与数据集", "数据概览", "多曲线对比"])
    expect(pages("分析")).toEqual(["域差异分析", "单模型预测", "多模型对比", "分析记录"])
  })

  it("does not contain the removed federated split entry", () => {
    const entries = nav.flatMap((group) => group.pages)
    expect(entries.some((page) => page.name === "联邦划分")).toBe(false)
    expect(entries.some((page) => page.to === "/data/federated")).toBe(false)
  })
})

describe("sidebar highlighting", () => {
  it("highlights the battery and dataset entry only on /data and its aliases", () => {
    expect(navActive("/data", "/data")).toBe(true)
    expect(navActive("/batteries", "/data")).toBe(true)
    expect(navActive("/splits", "/data")).toBe(true)
    expect(navActive("/data/overview", "/data")).toBe(false)
    expect(navActive("/data/trends", "/data")).toBe(false)
  })

  it("highlights overview and trends independently", () => {
    expect(navActive("/data/overview", "/data/overview")).toBe(true)
    expect(navActive("/data/overview", "/data/trends")).toBe(false)
    expect(navActive("/data/trends", "/data/trends")).toBe(true)
    expect(navActive("/data/trends", "/data/overview")).toBe(false)
    expect(navActive("/data", "/data/overview")).toBe(false)
    expect(navActive("/data", "/data/trends")).toBe(false)
  })
})
