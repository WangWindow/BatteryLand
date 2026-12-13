import { describe, expect, it } from "vitest"
import { nav, navActive } from "../src/app/shell"

function pages(group: string): string[] {
  return nav.find((item) => item.label === group)?.pages.map((page) => page.name) ?? []
}

describe("sidebar groups", () => {
  it("keeps the group names and the data pages in reading order", () => {
    expect(nav.map((group) => group.label)).toEqual(["数据", "实验", "联邦学习", "分析", "系统"])
    expect(pages("数据")).toEqual(["电池与数据集", "数据概览", "多曲线对比"])
    expect(pages("实验")).toEqual(["实验", "模型权重", "组件库"])
    expect(pages("联邦学习")).toEqual(["服务端", "联邦实验"])
    expect(pages("分析")).toEqual(["域差异分析", "单模型预测", "多模型对比"])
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

  it("highlights the server entry independently from the federated experiment list", () => {
    expect(navActive("/federated/server", "/federated/server")).toBe(true)
    expect(navActive("/federated/server", "/federated/experiments")).toBe(false)
    expect(navActive("/federated/experiments", "/federated/server")).toBe(false)
    expect(navActive("/federated/experiments", "/federated/experiments")).toBe(true)
  })

  it("highlights the federated entry on its list and on a federated experiment detail", () => {
    expect(navActive("/federated/experiments", "/federated/experiments")).toBe(true)
    expect(navActive("/federated/experiments/abc", "/federated/experiments")).toBe(true)
    expect(navActive("/experiments/abc", "/federated/experiments", true)).toBe(true)
    expect(navActive("/experiments/abc", "/federated/experiments")).toBe(false)
    expect(navActive("/experiments", "/federated/experiments", true)).toBe(false)
    expect(navActive("/experiments/abc", "/experiments", true)).toBe(false)
    expect(navActive("/experiments", "/experiments", true)).toBe(true)
  })
})
