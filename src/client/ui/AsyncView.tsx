import { Button, Result, Spin } from "antd"
import { Component, type ErrorInfo, type ReactNode, Suspense } from "react"

import { retryFailedImports } from "./feature"
import { description, inspectProblems, reportProblem } from "./problems"

/** A missing lazy bundle must not take down the other tabs or lose unsaved documents. */
export class AsyncView extends Component<{ label: string; children: ReactNode }> {
  state = { error: "" }

  static getDerivedStateFromError(error: unknown) {
    return { error: description(error) || "未能载入内容" }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    reportProblem(this.props.label, error, info.componentStack ?? "")
  }

  render() {
    const { error } = this.state
    if (error) {
      const module = /dynamically imported|importing a module|preload CSS|module script|ChunkLoadError/i.test(error)
      return (
        <Result
          status="warning"
          title={`无法打开${this.props.label}`}
          subTitle={module ? "暂时无法获取这个页面的资源。连接恢复后可单独重试，其他标签保持打开。" : error}
          extra={
            <>
              <Button
                type="primary"
                onClick={() => {
                  retryFailedImports()
                  this.setState({ error: "" })
                }}
              >
                重试当前内容
              </Button>
              <Button onClick={inspectProblems}>查看问题</Button>
            </>
          }
        />
      )
    }
    return (
      <Suspense
        fallback={
          <div className="center">
            <Spin />
            正在加载{this.props.label}…
          </div>
        }
      >
        {this.props.children}
      </Suspense>
    )
  }
}
