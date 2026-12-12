"""Resolve DeepPlatform model sources and parameters for domain-shift analysis."""

from __future__ import annotations

import ast
import hashlib
import math
from collections.abc import Callable
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.common.types import Record
from batteryland.providers.deeplatform.features.legacy_batterylife import (
    LEGACY_LAYOUT,
    SourceLayout,
    legacy_layout,
)
from batteryland.providers.deeplatform.features.runner import DeeplatformFeatureRunner
from batteryland.providers.features import ModelSource, ModelSpecification

DEEPLATFORM_LAYOUT = SourceLayout(
    models=Path("components/models"),
    loader=Path("components/datafactory/BatteryLifeDataset.py"),
    packages=(Path("components/layers"), Path("utils"), Path("core/register")),
)

_INPUT_DEFAULTS = {"seq_len": 20, "early_cycle_threshold": 100, "charge_discharge_length": 300}
# Same CPMLP defaults used by the platform's experiment editor.
_MODEL_DEFAULTS = {
    "cpmlp": {"d_ff": 256, "d_model": 128, "dropout": 0.0, "e_layers": 4, "d_layers": 2},
}
_POSITIVE_INTEGERS = {
    "seq_len",
    "early_cycle_threshold",
    "charge_discharge_length",
    "charge_discharge_len",
    "d_model",
    "d_ff",
    "n_heads",
    "enc_in",
    "dec_in",
    "c_out",
    "patch_len",
    "stride",
}
_NONNEGATIVE_INTEGERS = {"e_layers", "d_layers", "num_layers"}


def _model_tree(model_path: Path) -> ast.Module:
    tree = ast.parse(model_path.read_text(encoding="utf-8-sig"))
    model_class = next(
        (node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "Model"),
        None,
    )
    forward = (
        next(
            (
                node
                for node in model_class.body
                if isinstance(node, ast.FunctionDef) and node.name == "forward"
            ),
            None,
        )
        if model_class
        else None
    )
    if (
        forward is None
        or "return_embedding" not in {arg.arg for arg in forward.args.args}
        or len(forward.args.args) < 3
    ):
        raise DomainError(
            "unsupported_capability", "所选模型不支持 BatteryLife 的 return_embedding 接口"
        )
    required_args = len(forward.args.args) - len(forward.args.defaults) - 1
    if required_args > 2:
        raise DomainError("unsupported_capability", "所选模型的输入接口需要单独适配")
    return tree


def _argument_defaults(root: Path) -> Record:
    defaults = {}
    # Read literal argparse defaults without importing or executing training code.
    for path in sorted(root.glob("run*.py")) + [root / "main.py"]:
        if not path.is_file():
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8-sig"))):
            if (
                not isinstance(node, ast.Call)
                or not isinstance(node.func, ast.Attribute)
                or node.func.attr != "add_argument"
            ):
                continue
            keywords = {item.arg: item.value for item in node.keywords}
            flags = [
                item.value
                for item in node.args
                if isinstance(item, ast.Constant)
                and isinstance(item.value, str)
                and item.value.startswith("--")
            ]
            if flags and "default" in keywords:
                try:
                    key = (
                        ast.literal_eval(keywords["dest"])
                        if "dest" in keywords
                        else flags[0][2:].replace("-", "_")
                    )
                    defaults[key] = ast.literal_eval(keywords["default"])
                except ValueError, TypeError:
                    continue
    return defaults


def _model_parameters(root: Path, model_type: str, tree: ast.Module) -> tuple[Record, list[str]]:
    arguments = _argument_defaults(root)
    defaults = _INPUT_DEFAULTS | _MODEL_DEFAULTS.get(model_type.casefold(), {})
    defaults |= {
        key: value for key, value in arguments.items() if value is not None or key not in defaults
    }
    if "charge_discharge_len" in defaults:
        defaults["charge_discharge_length"] = defaults["charge_discharge_len"]
    references = set(_INPUT_DEFAULTS)
    optional = {key for key, value in arguments.items() if value is None}
    config_names = {"configs", "args", "config", "cfg"}
    model_class = next(
        node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "Model"
    )
    constructor = next(
        (
            node
            for node in model_class.body
            if isinstance(node, ast.FunctionDef) and node.name == "__init__"
        ),
        None,
    )
    if constructor is not None:
        positional = [*constructor.args.posonlyargs, *constructor.args.args][1:]
        if not any(arg.arg in config_names for arg in positional):
            # DeepPlatform models take named parameters instead of a config namespace.
            references.update(arg.arg for arg in [*positional, *constructor.args.kwonlyargs])
            positional_defaults = constructor.args.defaults
            literal_defaults = [
                *zip(
                    positional[len(positional) - len(positional_defaults) :],
                    positional_defaults,
                    strict=True,
                ),
                *zip(constructor.args.kwonlyargs, constructor.args.kw_defaults, strict=True),
            ]
            for arg, value_node in literal_defaults:
                if value_node is None:
                    continue
                try:
                    value = ast.literal_eval(value_node)
                except ValueError, TypeError:
                    continue
                defaults[arg.arg] = value
                if value is None:
                    optional.add(arg.arg)
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and (
            isinstance(node.value, ast.Name)
            and node.value.id in config_names
            or isinstance(node.value, ast.Attribute)
            and node.value.attr in config_names
            and isinstance(node.value.value, ast.Name)
            and node.value.value.id == "self"
        ):
            references.add(node.attr)
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "getattr"
            and len(node.args) >= 2
            and isinstance(node.args[0], ast.Name)
            and node.args[0].id in config_names
            and isinstance(node.args[1], ast.Constant)
            and isinstance(node.args[1].value, str)
        ):
            key = node.args[1].value
            references.add(key)
            if len(node.args) == 3:
                try:
                    value = ast.literal_eval(node.args[2])
                except ValueError, TypeError:
                    continue
                defaults.setdefault(key, value)
                if defaults[key] is None:
                    optional.add(key)
    parameters = {key: defaults.get(key) for key in sorted(references)}
    numeric = (
        _POSITIVE_INTEGERS | _NONNEGATIVE_INTEGERS | {key for key in references if "dropout" in key}
    )
    required = sorted(references - (optional - numeric))
    return parameters, required


def _validate_parameters(parameters: Record, defaults: Record, required: list[str]) -> None:
    missing = [key for key in required if parameters.get(key) is None]
    if missing:
        raise DomainError("invalid_input", "模型参数缺失或为空：" + "、".join(missing))
    errors = []
    for key, default in defaults.items():
        value = parameters.get(key)
        if value is None:
            continue
        if "dropout" in key:
            if type(value) not in {int, float} or not math.isfinite(value) or not 0 <= value <= 1:
                errors.append(f"{key} 必须是 0 到 1 的数值")
        elif key in _POSITIVE_INTEGERS:
            if type(value) is not int or value <= 0:
                errors.append(f"{key} 必须是正整数")
        elif key in _NONNEGATIVE_INTEGERS:
            if type(value) is not int or value < 0:
                errors.append(f"{key} 必须是非负整数")
        elif default is not None:
            expected = type(default)
            valid = type(value) in {int, float} if expected is float else type(value) is expected
            if not valid:
                errors.append(f"{key} 类型无效，应为 {expected.__name__}")
    if errors:
        raise DomainError("invalid_input", "模型参数无效：" + "；".join(errors))


def _source_digest(source: ModelSource, worker_path: Path) -> str:
    packages = (*LEGACY_LAYOUT.packages, *DEEPLATFORM_LAYOUT.packages)
    files = {
        *source.models.glob("*.py"),
        *[path for package in packages for path in (source.root / package).rglob("*.py")],
        source.loader,
        worker_path,
    }
    digest = hashlib.sha256()
    for path in sorted(files):
        digest.update(path.name.encode() + b"\0" + path.read_bytes())
    return digest.hexdigest()


class DeeplatformModelFeatures:
    """DeepPlatform model layout, parameter parsing and embedding worker."""

    def __init__(self, training_python: Path, worker_path: Path | None = None) -> None:
        self._worker_path = worker_path or Path(__file__).with_name("worker.py")
        self._runner = DeeplatformFeatureRunner(training_python, self._worker_path)

    def source(self, root: Path) -> ModelSource:
        root = root.expanduser().resolve()
        models = (
            root / LEGACY_LAYOUT.models
            if legacy_layout(root) is not None
            else root / DEEPLATFORM_LAYOUT.models
        )
        legacy_loader = root / LEGACY_LAYOUT.loader
        loader = legacy_loader if legacy_loader.is_file() else root / DEEPLATFORM_LAYOUT.loader
        if not models.is_dir() or not loader.is_file():
            raise DomainError(
                "integration_precondition_failed",
                f"未找到模型源码或曲线加载器：{root}；请检查 BATTERYLAND_PROVIDER_ROOT，"
                "或配置 BATTERYLAND_BATTERYLIFE_ROOT 为 BatteryLife 源码根目录",
            )
        return ModelSource(root=root, models=models, loader=loader)

    def architectures(self, source: ModelSource) -> list[Record]:
        options = []
        for path in sorted(source.models.glob("*.py")):
            if path.name.startswith("_"):
                continue
            parameters = dict(_INPUT_DEFAULTS)
            required = list(_INPUT_DEFAULTS)
            reason = None
            try:
                tree = _model_tree(path)
                parameters, required = _model_parameters(source.root, path.stem, tree)
            except DomainError as exc:
                reason = exc.message
            options.append(
                {
                    "model_type": path.stem,
                    "parameters": parameters,
                    "required_parameters": required,
                    "supported": reason is None,
                    "reason": reason,
                }
            )
        return options

    def specification(
        self,
        source: ModelSource,
        model_type: str,
        parameters: Record,
        *,
        fill_defaults: bool,
    ) -> ModelSpecification:
        if "charge_discharge_len" in parameters:
            parameters.setdefault("charge_discharge_length", parameters["charge_discharge_len"])
        if model_type.casefold() == "cptransformer" and any(
            parameters.get(key) in (1, True, "1") for key in ("use_LoRA", "use_adapter")
        ):
            model_type = "CPTransformer_adapter_lora"
        candidates = [
            path
            for path in source.models.glob("*.py")
            if path.stem.casefold() == model_type.casefold()
        ]
        if len(candidates) != 1:
            raise DomainError(
                "unsupported_capability", f"BatteryLife 源码中未找到模型 {model_type}"
            )
        model_path = candidates[0]
        tree = _model_tree(model_path)
        defaults, required = _model_parameters(source.root, model_path.stem, tree)
        if fill_defaults:
            parameters = defaults | parameters
        parameters.setdefault("charge_discharge_len", parameters.get("charge_discharge_length"))
        _validate_parameters(parameters, defaults, required)
        for key in ("seq_len", "early_cycle_threshold", "charge_discharge_length"):
            if type(parameters.get(key)) is not int or parameters[key] <= 0:
                raise DomainError("invalid_input", f"模型配置缺少有效的 {key}")
        if (
            parameters["seq_len"] > parameters["early_cycle_threshold"]
            or parameters["charge_discharge_length"] % 2
        ):
            raise DomainError("invalid_input", "窗口长度或曲线重采样长度无效")
        module = ".".join(model_path.relative_to(source.root).with_suffix("").parts)
        return ModelSpecification(
            model_type=model_path.stem,
            model_module=module,
            parameters=parameters,
            source_sha256=_source_digest(source, self._worker_path),
        )

    def worker_path(self) -> Path:
        return self._worker_path

    def run(
        self,
        request: Record,
        progress: Callable[[int, int, str], None],
    ) -> Record:
        return self._runner.run(request, progress)
