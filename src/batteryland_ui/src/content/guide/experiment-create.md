## 普通实验

1. 从划分详情点「用于新实验」，或在[实验](/experiments)页点「新建实验」。
2. 编辑 YAML，或点「导入 YAML」载入已有配置。右侧可查字段说明、选择划分和源模型。
3. 等待自动校验，或点「校验配置」。通过后点「保存草稿」，再到详情页点「提交训练」。

## 联邦实验

只想看训练过程？打开[双客户端演示](/federated/experiments/demo)，无需编辑 YAML。

要自定义模型或聚合算法：

1. 在[服务端](/federated/server)启动聚合服务，再到[联邦实验](/federated/experiments)点「新建联邦实验」。
2. 保留 `task.type: BatteryLifeFederated`。在 `batteryland.federated` 中设置 `expected_clients`（至少 2）、`rounds`（聚合轮数）、`local_epochs`（每轮本地训练轮数）和 `strategy`（算法及参数）。
3. 联邦实验不填写 `batteryland.split`。校验、保存并提交后，在「房间与客户端」点「加入客户端」，分别选择本地划分。
4. 客户端到齐后自动训练。见[查看逐轮指标和最终权重](/guide/experiment-run)。
