import { Drawer, Radio } from "antd"
import type { Library } from "../../contracts/http/data"

export interface Appearance {
  dark: boolean
  preference: string
  onTheme: (theme: string) => void
}

export function Settings({
  preference,
  onTheme,
  library,
  onClose,
}: Omit<Appearance, "dark"> & { library: Library; onClose: () => void }) {
  return (
    <Drawer title="工作台设置" open onClose={onClose} size="min(420px, 95vw)">
      <h2>外观</h2>
      <Radio.Group
        value={preference}
        onChange={(e) => onTheme(e.target.value)}
        optionType="button"
        options={[
          { value: "system", label: "跟随系统" },
          { value: "light", label: "浅色" },
          { value: "dark", label: "深色" },
        ]}
      />
      <h2 className="settings-subheading">本机服务</h2>
      <dl className="metadata">
        <dt>版本</dt>
        <dd>BatteryLand {library.version}</dd>
        <dt>工作台地址</dt>
        <dd>{location.origin}</dd>
        <dt>实例标识</dt>
        <dd>
          <code>{library.instance}</code>
        </dd>
        <dt>数据源</dt>
        <dd>{library.sources.length} 个已登记目录</dd>
        <dt>系统日志</dt>
        <dd>每段 1 MiB，保留最近 4 段</dd>
      </dl>
      <p className="fine-print">目录索引和文件选择保存在服务器。界面偏好保存在当前浏览器。本机打开的文本不会上传。</p>
    </Drawer>
  )
}
