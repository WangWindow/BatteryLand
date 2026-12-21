"""用 deeplatform 的模型类做前向特征提取。

域诊断和研究只做前向计算，不构建实验。模型类来自随工作台分发的 deeplatform，
环境变量 BATTERYLAND_PLATFORM 指向它的目录；
权重是平台保存在实验目录里的 safetensors。
"""

import torch
from safetensors.torch import load_file


def network(model: dict, checkpoint: str | None, seed: int) -> torch.nn.Module:
    """按配置里的模型类型和参数构建网络。

    给出 checkpoint 时加载权重，否则按种子初始化。
    """
    from core.register.autodiscover import autodiscover_components
    from core.register.registryhub import R

    autodiscover_components()
    torch.manual_seed(seed)
    module = R.model.get(model["type"])(**model.get("params", {}))
    if checkpoint:
        module.load_state_dict(load_file(checkpoint, device="cpu"), strict=True)
    return module.eval()


@torch.inference_mode()
def embedding(
    module: torch.nn.Module,
    values: torch.Tensor,
    mask: torch.Tensor,
    width: int,
) -> torch.Tensor:
    """预测头之前的表示，每块电芯一行，宽度为 width。

    mask 与平台训练时的约定相同：1 表示观测到的循环，0 表示补零的位置。
    序列模型返回各个位置拼接后的表示，按位置取平均；其余模型的表示本来就是每块电芯一行。
    """
    _, hidden = module(values, mask, return_embedding=True)
    hidden = hidden.reshape(len(values), -1)
    if hidden.shape[1] == width:
        return hidden
    if hidden.shape[1] != width * mask.shape[1]:
        raise ValueError("Embedding width does not match the model")
    # Pool visible positions, preserving the hidden dimension for PCA.
    tokens = hidden.reshape(len(values), mask.shape[1], width)
    visible = mask.to(tokens.dtype).unsqueeze(-1)
    return (tokens * visible).sum(dim=1) / visible.sum(dim=1).clamp_min(1)


def pad(values: torch.Tensor, observed: int, capacity: int) -> torch.Tensor:
    """观测到的循环排在前面，其余位置补零，使输入达到模型训练时的长度。"""
    missing = capacity - observed
    if missing <= 0:
        return values
    zeros = torch.zeros(
        (values.shape[0], missing, *values.shape[2:]), dtype=values.dtype
    )
    return torch.cat((values[:, :observed], zeros), dim=1)
