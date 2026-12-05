"""Build a portable ONNX deployment package from a completed experiment."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import threading
import uuid
import zipfile
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.training.runtime import TrainingRuntime

PRECISIONS = {"fp32", "fp16", "int8"}
WEIGHT_SUFFIXES = {".safetensors", ".pth", ".pt", ".bin"}


def _sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def export_digest(source: Record) -> str:
    """Name a cached export by every input the archive contains.

    The archive bundles the configuration, the weights and both scalers, so the
    cache key must cover all of them; using the weights alone would serve an
    archive built from a different scaler or configuration.
    """
    material = "\0".join(
        str(source.get(key) or "")
        for key in (
            "config_sha256",
            "weights_sha256",
            "scaler_sha256",
            "life_class_scaler_sha256",
        )
    )
    return hashlib.sha256(material.encode()).hexdigest()[:10]


def _safe_name(value: str) -> str:
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", value).strip("-._")
    return name[:60] or "model"


def _read_json(path: Path) -> Record:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise DomainError("provider_unavailable", "模型导出结果无法读取") from error
    if not isinstance(value, dict):
        raise DomainError("provider_unavailable", "模型导出结果格式无效")
    return value


class ModelExportService:
    def __init__(
        self,
        settings: Settings,
        units: UnitOfWorkFactory,
        artifacts: ArtifactService,
        checkpoints: CheckpointService | None = None,
    ) -> None:
        self.settings = settings
        self.units = units
        self.artifacts = artifacts
        self.checkpoints = checkpoints
        self.runtime = TrainingRuntime(settings.training_python)
        self.root = settings.data_dir / "exports"
        self._lock = threading.Lock()

    def export(self, experiment_id: str, precision: str = "fp32") -> tuple[Path, str]:
        if precision not in PRECISIONS:
            raise DomainError("invalid_input", "不支持的导出精度")
        with self.units() as unit:
            experiment = unit.experiments.get(experiment_id)
            validated = unit.validated_inputs.get(experiment_id)
            files = unit.artifacts.for_experiment(experiment_id)
        if experiment["state"] != "succeeded":
            raise DomainError("conflict", "只有已完成的实验可以导出模型")
        config = validated.get("config")
        config_text = validated.get("config_text")
        if not isinstance(config, dict) or not isinstance(config_text, str):
            raise DomainError("integration_precondition_failed", "实验缺少可导出的训练配置")
        model_spec = config.get("model")
        if not isinstance(model_spec, dict):
            raise DomainError("integration_precondition_failed", "训练配置缺少模型定义")
        model_type = model_spec.get("type")
        model_params = model_spec.get("params") or {}
        if not isinstance(model_type, str) or not isinstance(model_params, dict):
            raise DomainError("integration_precondition_failed", "训练配置的模型定义无效")
        early_cycles, length = self._input_shape(config, model_params)
        weights = self._weight_artifact(files)
        scaler_source = self._scaler_source(files, experiment_id, "label_scaler")
        if weights is None or scaler_source is None:
            raise DomainError(
                "integration_precondition_failed",
                "实验缺少模型权重或 label_scaler，无法导出",
            )
        weights_path = self._artifact_path(weights)
        scaler_path, scaler_sha = scaler_source
        life_source = self._scaler_source(files, experiment_id, "life_class_scaler")
        source = {
            "config_sha256": hashlib.sha256(config_text.encode()).hexdigest(),
            "weights_sha256": weights.get("sha256") or _sha256(weights_path),
            "scaler_sha256": scaler_sha or _sha256(scaler_path),
        }
        if life_source is not None:
            source["life_class_scaler_sha256"] = life_source[1] or _sha256(life_source[0])
        request = {
            "provider_root": str(self.settings.provider_root),
            "model_type": model_type,
            "model_params": model_params,
            "weights_path": str(weights_path),
            "scaler_path": str(scaler_path),
            "early_cycles": early_cycles,
            "length": length,
            "precision": precision,
            "experiment_id": experiment_id,
            "experiment_name": experiment.get("name"),
            "experiment_created_at": experiment.get("created_at"),
            "dataset": self._dataset_name(config),
            "source": source,
        }
        safe = _safe_name(str(experiment.get("name") or experiment_id))
        digest = export_digest(source)
        name = f"{safe}-{precision}-{digest}.zip"
        with self._lock:
            target = self.root / name
            if target.is_file():
                return target, name
            work = self.root / ".work" / uuid.uuid4().hex
            work.mkdir(parents=True)
            try:
                self._run_worker(work, request)
                self._write_docs(work, experiment, precision, early_cycles, length)
                self._write_zip(
                    target,
                    work,
                    experiment,
                    config_text,
                    weights_path,
                    scaler_path,
                    life_source[0] if life_source is not None else None,
                )
            finally:
                shutil.rmtree(work, ignore_errors=True)
        return target, name

    @staticmethod
    def _input_shape(config: Record, model_params: Record) -> tuple[int, int]:
        factory = config.get("datafactory")
        params = factory.get("params") if isinstance(factory, dict) else None
        params = params if isinstance(params, dict) else {}
        early = params.get("early_cycle_threshold", model_params.get("early_cycle_threshold"))
        length = params.get("charge_discharge_len", model_params.get("charge_discharge_length"))
        if type(early) is not int or type(length) is not int or early < 1 or length < 1:
            raise DomainError("integration_precondition_failed", "训练配置缺少有效的曲线输入尺寸")
        return early, length

    @staticmethod
    def _dataset_name(config: Record) -> str | None:
        factory = config.get("datafactory")
        params = factory.get("params") if isinstance(factory, dict) else None
        value = params.get("dataset") if isinstance(params, dict) else None
        return value if isinstance(value, str) else None

    @staticmethod
    def _weight_artifact(files: list[Record]) -> Record | None:
        candidates = [
            item
            for item in files
            if item.get("kind") == "checkpoint"
            and Path(str(item.get("name"))).suffix.casefold() in WEIGHT_SUFFIXES
        ]
        for preferred in ("model.safetensors", "model.pth", "model.pt"):
            match = next((item for item in candidates if item.get("name") == preferred), None)
            if match is not None:
                return match
        return candidates[0] if candidates else None

    def _scaler_source(
        self, files: list[Record], experiment_id: str, name: str
    ) -> tuple[Path, str | None] | None:
        """Trust only run-produced scalers or scalers in a registered bundle."""
        for item in files:
            if item.get("name") == name and item.get("origin") == "deeplatform_process":
                return self._artifact_path(item), item.get("sha256")
        if self.checkpoints is None:
            return None
        try:
            with self.units() as unit:
                bundle = unit.checkpoints.for_experiment(experiment_id)
        except DomainError:
            bundle = None
        if bundle is None:
            return None
        item = next((file for file in bundle["files"] if file["role"] == name), None)
        if item is None:
            return None
        return self.checkpoints.files.resolve(item["relative_key"]), item["sha256"]

    def _artifact_path(self, artifact: Record) -> Path:
        path, _ = self.artifacts.download(str(artifact["id"]))
        return path

    def _run_worker(self, work: Path, request: Record) -> None:
        request_path = work / "request.json"
        request_path.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        worker = Path(__file__).with_name("worker.py")
        environment = self.runtime.environment(
            {
                "PYTHONPATH": str(self.settings.provider_root),
                "PYTHONDONTWRITEBYTECODE": "1",
            }
        )
        try:
            result = subprocess.run(
                [str(self.settings.training_python), str(worker), str(request_path)],
                cwd=self.settings.provider_root,
                env=environment,
                capture_output=True,
                text=True,
                timeout=900,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise DomainError("provider_unavailable", "训练环境无法启动模型导出") from error
        outcome = work / "worker-result.json"
        if result.returncode != 0 or not outcome.is_file():
            value = _read_json(outcome) if outcome.is_file() else {}
            message = value.get("error") or result.stderr.strip()[-800:] or "未知错误"
            raise DomainError("provider_unavailable", f"模型导出失败：{message}")

    def _write_docs(
        self,
        work: Path,
        experiment: Record,
        precision: str,
        early_cycles: int,
        length: int,
    ) -> None:
        metadata_path = work / "metadata.json"
        metadata = _read_json(metadata_path)
        (work / "infer.py").write_text(INFER_SCRIPT, encoding="utf-8")
        (work / "requirements.txt").write_text("numpy>=2.0\nonnxruntime>=1.20\n", encoding="utf-8")
        name = str(experiment.get("name") or experiment["id"])
        (work / "README.md").write_text(
            README_TEMPLATE.format(
                name=name,
                precision=precision,
                early_cycles=early_cycles,
                length=length,
            ),
            encoding="utf-8",
        )
        files = metadata.get("files")
        if not isinstance(files, dict):
            files = {}
        for filename in ("model.onnx", "example_input.npz", "expected_output.npz"):
            path = work / filename
            if path.is_file():
                files[filename] = _sha256(path)
        for filename in ("infer.py", "requirements.txt", "README.md"):
            files[filename] = _sha256(work / filename)
        metadata["files"] = files
        metadata_path.write_text(
            json.dumps(metadata, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
            encoding="utf-8",
        )

    def _write_zip(
        self,
        target: Path,
        work: Path,
        experiment: Record,
        config_text: str,
        weights_path: Path,
        scaler_path: Path,
        life_scaler_path: Path | None,
    ) -> None:
        target.parent.mkdir(parents=True, exist_ok=True)
        safe = _safe_name(str(experiment.get("name") or experiment["id"]))
        root = f"batteryland-export-{safe}"
        temporary = target.with_suffix(".zip.tmp")
        with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as archive:
            for path in sorted(work.iterdir()):
                if path.is_file() and path.name not in {"request.json", "worker-result.json"}:
                    archive.write(path, f"{root}/{path.name}")
            archive.writestr(f"{root}/source/config.yaml", config_text)
            archive.write(weights_path, f"{root}/source/{weights_path.name}")
            archive.write(scaler_path, f"{root}/source/{scaler_path.name}")
            if life_scaler_path is not None:
                archive.write(life_scaler_path, f"{root}/source/{life_scaler_path.name}")
        temporary.replace(target)

    def close(self) -> None:
        shutil.rmtree(self.root / ".work", ignore_errors=True)


INFER_SCRIPT = '''"""Standalone ONNX inference for a BatteryLand deployment package."""

from __future__ import annotations

import argparse
import csv
from pathlib import Path

import numpy as np
import onnxruntime as ort

INPUT_NAMES = ("cycle_curve_data", "curve_attn_mask")
OUTPUT_NAME = "eol_cycles"


def main() -> None:
    parser = argparse.ArgumentParser(description="Run BatteryLand EOL ONNX inference")
    parser.add_argument("--model", type=Path, default=Path(__file__).with_name("model.onnx"))
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--device-id", type=int, default=0)
    args = parser.parse_args()
    if args.output.exists():
        raise SystemExit(f"Output already exists: {args.output}")
    if args.output.suffix.casefold() not in {".csv", ".npz"}:
        raise SystemExit("Output must end in .csv or .npz")
    with np.load(args.input, allow_pickle=False) as data:
        missing = [name for name in INPUT_NAMES if name not in data.files]
        if missing:
            raise SystemExit(f"Input NPZ is missing arrays: {missing}")
        curves = data[INPUT_NAMES[0]]
        mask = data[INPUT_NAMES[1]]
        cell_ids = data["cell_ids"].tolist() if "cell_ids" in data.files else None
    if curves.ndim != 4 or curves.shape[2] != 3 or mask.shape != (curves.shape[0], curves.shape[1]):
        raise SystemExit("Expected cycle_curve_data [B,N,3,L] and curve_attn_mask [B,N]")
    if not np.isfinite(curves).all() or not np.isfinite(mask).all():
        raise SystemExit("Input values must be finite")
    provider = "CUDAExecutionProvider" if args.device == "cuda" else "CPUExecutionProvider"
    if provider not in ort.get_available_providers():
        raise SystemExit(f"{provider} is unavailable")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    providers = (
        [(provider, {"device_id": args.device_id})] if args.device == "cuda" else [provider]
    )
    session = ort.InferenceSession(str(args.model), sess_options=options, providers=providers)
    prediction = session.run(
        [OUTPUT_NAME],
        {INPUT_NAMES[0]: curves.astype(np.float32), INPUT_NAMES[1]: mask.astype(np.float32)},
    )[0]
    if prediction.shape != (curves.shape[0], 1):
        raise SystemExit(f"Unexpected output shape: {prediction.shape}")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.output.suffix.casefold() == ".npz":
        with args.output.open("xb") as stream:
            np.savez(stream, eol_cycles=prediction)
    else:
        ids = cell_ids or [f"sample_{index + 1}" for index in range(len(curves))]
        with args.output.open("x", newline="", encoding="utf-8") as stream:
            writer = csv.writer(stream)
            writer.writerow(("sample_index", "cell_id", "visible_cycles", "eol_cycles"))
            writer.writerows(
                (index + 1, ids[index], int(mask[index].sum()), float(prediction[index, 0]))
                for index in range(len(curves))
            )
    print(f"Wrote {len(curves)} EOL predictions: {args.output}")


if __name__ == "__main__":
    main()
'''

README_TEMPLATE = """# {name} 模型部署包

由 BatteryLand 导出的 ONNX EOL 模型，精度 `{precision}`。输入为已预处理的电池曲线，
输出为总寿命（cycles），标签反标准化已经包含在计算图中。

## 运行

```bash
python -m pip install -r requirements.txt
python infer.py --input example_input.npz --output predictions.csv
```

使用自己的输入：

```bash
python infer.py --input your_input.npz --output predictions.csv
```

GPU 推理需要安装 `onnxruntime-gpu` 并添加 `--device cuda --device-id 0`。

## 输入

`cycle_curve_data`：`float32 [B, {early_cycles}, 3, {length}]`，通道为 V/I/Q。
`curve_attn_mask`：`float32 [B, {early_cycles}]`，从第一个周期开始连续为 1。
`cell_ids`（可选）：Unicode `[B]`，用于结果 CSV。

输入必须已经按训练流程完成归一化、重采样和充放电顺序处理；本包不包含数据预处理。

## 输出

`eol_cycles`：`float32 [B, 1]`，单位为总寿命 cycles，不是剩余寿命。

## 包内文件

- `model.onnx`：自包含推理模型
- `infer.py`：ONNX Runtime 推理脚本
- `example_input.npz` / `expected_output.npz`：示例与参考输出
- `metadata.json`：来源、输入输出、标准化器、校验和
- `source/`：原始配置、权重和 scaler，用于复现或重新导出
- `requirements.txt`：运行时依赖

示例只用于检查运行链路，不代表完整数据集精度。
"""
