"""Read bounded tensor archives and verify EOL networks on CUDA."""

import json
import math
import re
import zipfile
from pathlib import Path

import numpy as np
import torch

from batteryland_compute.models.cycle import build_model

_LIMIT = 32 * 1024**2


class InvalidWeight(ValueError):
    """A short diagnostic that is safe for the client to display."""


def _read_npz(path: Path) -> dict[str, np.ndarray]:
    # Validate the advertised NPY payload *before* NumPy attempts allocation.
    with zipfile.ZipFile(path) as archive:
        files = archive.infolist()
        if (
            not 1 <= len(files) <= 512
            or sum(f.file_size for f in files) > _LIMIT
        ):
            raise InvalidWeight("size")
        names = set()
        for file in files:
            name = file.filename
            if (
                not re.fullmatch(r"[a-zA-Z_][\w.]{0,199}\.npy", name, re.ASCII)
                or name in names
            ):
                raise InvalidWeight("archive")
            names.add(name)
            if file.compress_type not in (
                zipfile.ZIP_STORED,
                zipfile.ZIP_DEFLATED,
            ):
                raise InvalidWeight("archive")
            with archive.open(file) as chunk:
                version = np.lib.format.read_magic(chunk)
                if version == (1, 0):
                    shape, _, dtype = np.lib.format.read_array_header_1_0(chunk)
                elif version == (2, 0):
                    shape, _, dtype = np.lib.format.read_array_header_2_0(chunk)
                else:
                    raise InvalidWeight("archive")
                if (
                    dtype.kind not in "fi"
                    or len(shape) > 6
                    or any(not 0 < n <= _LIMIT for n in shape)
                ):
                    raise InvalidWeight("dtype")
                if (
                    math.prod(shape) * dtype.itemsize + chunk.tell()
                    != file.file_size
                ):
                    raise InvalidWeight("archive")
    with np.load(path, allow_pickle=False) as arrays:
        return {key: arrays[key] for key in arrays.files}


def _torch_state(path: Path) -> dict[str, torch.Tensor]:
    """Accept only a modern torch.save ZIP with a tensor state_dict."""
    with zipfile.ZipFile(path) as archive:
        files = archive.infolist()
        if len(files) > 520 or sum(f.file_size for f in files) > _LIMIT:
            raise InvalidWeight("size")
        contents = set()
        roots = set()
        for file in files:
            root, _, part = file.filename.partition("/")
            if (
                root in ("", ".", "..")
                or not re.fullmatch(
                    r"data\.pkl|data/\d+|byteorder|version|\.format_version|"
                    r"\.storage_alignment|\.data/serialization_id",
                    part,
                )
                or part in contents
                or file.compress_type != zipfile.ZIP_STORED
            ):
                raise InvalidWeight("state")
            roots.add(root)
            contents.add(part)
        if len(roots) != 1 or not {"data.pkl", "version"} <= contents:
            raise InvalidWeight("state")
    # No arbitrary globals, TorchScript modules or legacy pickled models.
    try:
        state = torch.load(path, map_location="cuda:0", weights_only=True)
    except torch.cuda.OutOfMemoryError:
        raise
    except Exception as exc:
        raise InvalidWeight("state") from exc
    if isinstance(state, dict) and state.keys() == {"state_dict"}:
        state = state["state_dict"]
    if not isinstance(state, dict) or not 1 <= len(state) <= 512:
        raise InvalidWeight("state")
    return state


def _read(path: Path, kind: str) -> dict[str, torch.Tensor]:
    if not 0 < path.stat().st_size <= _LIMIT:
        raise InvalidWeight("size")
    try:
        if kind == "npz":
            arrays = {
                k: torch.from_numpy(v) for k, v in _read_npz(path).items()
            }
        elif kind in ("pt", "pth"):
            arrays = _torch_state(path)
        elif kind == "safetensors":
            from safetensors import safe_open

            with safe_open(
                str(path), framework="pt", device="cuda:0"
            ) as reader:
                if not 1 <= len(reader.keys()) <= 512:
                    raise InvalidWeight("size")
                arrays = {key: reader.get_tensor(key) for key in reader.keys()}
        else:
            raise InvalidWeight("archive")
        size = 0
        for key, tensor in arrays.items():
            if (
                not isinstance(key, str)
                or not re.fullmatch(r"[a-zA-Z_][\w.]{0,199}", key, re.ASCII)
                or not isinstance(tensor, torch.Tensor)
                or tensor.layout != torch.strided
                or tensor.is_meta
                or tensor.ndim > 6
                or not tensor.numel()
            ):
                raise InvalidWeight("state")
            size += tensor.numel() * tensor.element_size()
            if size > _LIMIT:
                raise InvalidWeight("size")
        return arrays
    except InvalidWeight, MemoryError, OSError, torch.cuda.OutOfMemoryError:
        raise
    except Exception as exc:
        raise InvalidWeight("archive") from exc


def _projection_name(key: str, transformer: bool) -> str:
    """Map the cycle MLPs and the final readout to local module names."""
    if key.startswith("intra_embed."):
        return "cycles.1." + key.removeprefix("intra_embed.")
    if transformer:
        if key.startswith("projection."):
            return "head." + key.removeprefix("projection.")
    else:
        for prefix, target in (
            ("inter_flatten.1.", "sequence.1."),
            ("head_output.", "head."),
        ):
            if key.startswith(prefix):
                return target + key[len(prefix) :]
    block = re.fullmatch(
        r"(intra|inter)_MLP\.(\d+)\.(in_linear|out_linear|ln)\.(weight|bias)",
        key,
    )
    if not block:
        return key
    group, number, layer, parameter = block.groups()
    if transformer and group == "inter":
        raise InvalidWeight("unexpected")
    prefix = "cycles" if group == "intra" else "sequence"
    field = {
        "in_linear": "transform.0",
        "out_linear": "transform.3",
        "ln": "norm",
    }[layer]
    return f"{prefix}.2.{number}.{field}.{parameter}"


def _translate(
    tensors: dict[str, torch.Tensor], config: dict
) -> dict[str, torch.Tensor]:
    """Match DeepPlatform's default ReLU models on fully observed windows."""
    transformer = config["model"] == "CPTransformer"
    result = {}
    projections: dict[str, dict[str, torch.Tensor]] = {}

    def add(name: str, value: torch.Tensor):
        if name in result:
            raise InvalidWeight("unexpected")
        result[name] = value

    for raw, value in tensors.items():
        if value.dtype not in (
            torch.float16,
            torch.float32,
            torch.float64,
            torch.bfloat16,
        ):
            raise InvalidWeight("dtype")
        key = raw.removeprefix("module.")
        layer = re.fullmatch(
            r"inter_TransformerEncoder\.attn_layers\.(\d+)\.(.+)\.(weight|bias)",
            key,
        )
        if transformer and key == "pe.pe":
            if value.ndim != 3:
                raise InvalidWeight("unexpected")
            add("sequence.0.encoding", value[:, : config["early_cycles"]])
        elif transformer and layer:
            index, part, field = layer.groups()
            if index not in {str(i) for i in range(config["sequence_layers"])}:
                raise InvalidWeight("unexpected")
            prefix = f"sequence.{int(index) + 1}."
            projection = re.fullmatch(
                r"attention\.(query|key|value)_projection", part
            )
            if projection:
                key = prefix + "self_attn.in_proj_" + field
                group = projections.setdefault(key, {})
                if projection[1] in group:
                    raise InvalidWeight("unexpected")
                group[projection[1]] = value
                continue
            if part in ("conv1", "conv2"):
                part = "linear" + part[-1]
                if field == "weight":
                    if value.ndim != 3 or value.shape[-1] != 1:
                        raise InvalidWeight("unexpected")
                    value = value.squeeze(-1)
            elif part == "attention.out_projection":
                part = "self_attn.out_proj"
            elif part not in ("norm1", "norm2"):
                raise InvalidWeight("unexpected")
            add(prefix + part + "." + field, value)
        else:
            add(_projection_name(key, transformer), value)
    # PyTorch packs the three projections into one matrix, in Q/K/V order.
    for key, parts in projections.items():
        order = ("query", "key", "value")
        if parts.keys() != set(order):
            raise InvalidWeight("missing " + key)
        width = config["width"]
        shape = (width, width) if key.endswith("weight") else (width,)
        if any(t.shape != shape for t in parts.values()):
            raise InvalidWeight("attention")
        add(key, torch.cat([parts[p].to("cuda:0") for p in order]))
    return result


def _normalization(request: dict, arrays: dict) -> tuple[float, float] | None:
    mean = arrays.pop("mean", None)
    scale = arrays.pop("scale", None)
    mode = request["normalization"]
    if mode == "finetune":
        return None
    if mode == "identity":
        return 0.0, 1.0
    if mode == "scaled":
        mean, scale = request["mean"], request["scale"]
    elif (
        mean is None or scale is None or mean.numel() != 1 or scale.numel() != 1
    ):
        raise InvalidWeight("scale")
    else:
        mean, scale = mean.item(), scale.item()
    if not (abs(mean) <= 1e9 and 0 < scale <= 1e9):
        raise InvalidWeight("scale")
    return float(mean), float(scale)


@torch.inference_mode()
def check() -> None:
    request = json.loads(Path("request.json").read_text(encoding="utf-8"))
    config = request["config"]
    arrays = _read(Path("original"), request["format"])
    normalization = _normalization(request, arrays)
    model = build_model(config).eval().to("cuda:0")
    expected = model.state_dict()
    state = {}
    for name, value in _translate(arrays, config).items():
        tensor = expected.get(name)
        if tensor is None or name in state:
            raise InvalidWeight("unexpected")
        if tuple(tensor.shape) != value.shape:
            raise InvalidWeight(
                f"shape {name} {list(value.shape)} {list(tensor.shape)}"
            )
        item = value.to(device=tensor.device, dtype=tensor.dtype)
        if not torch.isfinite(item).all():
            raise InvalidWeight("nonfinite")
        state[name] = item
    if missing := expected.keys() - state.keys():
        raise InvalidWeight("missing " + min(missing))
    model.load_state_dict(state, strict=True)
    sample = torch.zeros(
        (1, config["early_cycles"], 3, config["points_per_cycle"]),
        device="cuda:0",
    )
    result = model(sample)
    if result.shape != (1,) or not torch.isfinite(result).all():
        raise InvalidWeight("output")
    data = {k: v.cpu().numpy() for k, v in model.state_dict().items()}
    summary = {}
    if normalization is not None:
        summary["mean"], summary["scale"] = normalization
    np.savez("last.npz", **data, **summary)
    Path("checked.json").write_text(
        json.dumps(summary, allow_nan=False), encoding="utf-8"
    )
