import { Result, Spin } from "antd"
import { Component, type ReactNode, Suspense } from "react"

/** A missing lazy bundle must not take down the other tabs or lose unsaved documents. */
export class AsyncView extends Component<{ label: string; children: ReactNode }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (this.state.failed) {
      return (
        <Result
          status="warning"
          title={`无法打开${this.props.label}`}
          subTitle="请先另存其他标签中的修改，确认服务仍在运行，再刷新页面。"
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
