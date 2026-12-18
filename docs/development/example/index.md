# 调用示例

以下示例只读取本机服务。先运行 `./scripts/run.sh`，如果终端打印的端口不是 8000，请相应修改 `base`。

## 核对运行版本

```bash
base=http://127.0.0.1:8000
curl -fsS "$base/health"
```

确认 `status` 为 `ok`，并对照“设置”中的 `version` 与 `buildId`。同一开发版本的不同源码构建可以用 `buildId` 区分。

## 估算一个分组还需处理多少文件

```bash
curl -fsS "$base/api/library"
```

从 `sources` 中选定一个数据源，将下面的占位符替换成它的 `id`，分组名换成目录里存在的名称。

```bash
id='替换成数据源标识'
curl -fsSG "$base/api/sources/$id/inspection-plan" --data-urlencode 'group=CALCE'
```

`count` 是符合条件的文件数，`reviewed` 是成功建立索引的文件数。两者相减得到尚需补建的数量，已经包含读取失败项。这个查询不会改动勾选状态或启动 Python。
