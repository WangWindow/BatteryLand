"""Build a portable ONNX deployment package from a completed experiment."""

from __future__ import annotations

import hashlib
import json
import logging
import re
import shutil
import subprocess
import threading
import time
import uuid
import zipfile
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.training.paths import experiment_directory
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.provider.interface import TrainingProvider
from batteryland.provider.records import is_process_origin

PRECISIONS = {"fp32", "fp16", "int8"}
WEIGHT_SUFFIXES = {".safetensors", ".pth", ".pt", ".bin"}
# A file served right now is leased; a just-written archive is also younger than
# this grace period, so a download cannot be removed between stat and stream.
EXPORT_FRESH_SECONDS = 300
LOGGER = logging.getLogger(__name__)


def evict_export_cache(
    root: Path,
    *,
    ttl_seconds: int,
    max_bytes: int,
    protected: set[Path] | None = None,
    fresh_seconds: int = EXPORT_FRESH_SECONDS,
    now: float | None = None,
) -> list[str]:
    """Delete cached exports by age and then by total-size budget.

    Only regular ``*.zip`` files directly below ``root`` are candidates.
    ``protected`` paths (active downloads) and files younger than
    ``fresh_seconds`` are never deleted, though they still count toward the
    size budget.  A zero setting disables that limit.
    """
    if not root.is_dir():
        return []
    moment = time.time() if now is None else now
    guarded = {path.resolve() for path in (protected or set())}
    entries: list[tuple[float, int, Path]] = []
    try:
        candidates = sorted(root.iterdir())
    except OSError:
        return []
    for path in candidates:
        if path.suffix.casefold() != ".zip" or path.is_symlink() or not path.is_file():
            continue
        try:
            stat = path.stat()
        except OSError:
            continue
        entries.append((stat.st_mtime, stat.st_size, path))

    removed: list[str] = []
    remaining: list[tuple[float, int, Path]] = []
    for mtime, size, path in entries:
        age = moment - mtime
        keep = (
            path.resolve() in guarded
            or age <= fresh_seconds
            or ttl_seconds <= 0
            or age <= ttl_seconds
        )
        if keep:
            remaining.append((mtime, size, path))
            continue
        try:
            path.unlink()
        except OSError:
            remaining.append((mtime, size, path))
            continue
        removed.append(path.name)

    if max_bytes <= 0:
        return removed
    total = sum(size for _, size, _ in remaining)
    for mtime, size, path in sorted(remaining, key=lambda item: (item[0], item[2].name)):
        if total <= max_bytes:
            break
        if path.resolve() in guarded or moment - mtime <= fresh_seconds:
            continue
        try:
            path.unlink()
        except OSError:
            continue
        total -= size
        removed.append(path.name)
    return removed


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
            "split_sha256",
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
        *,
        provider: TrainingProvider,
    ) -> None:
        self.settings = settings
        self.units = units
        self.artifacts = artifacts
        self.checkpoints = checkpoints
        self.provider = provider
        self.runtime = TrainingRuntime(settings.training_python)
        self.root = settings.data_dir / "exports"
        self._lock = threading.Lock()
        self._leases: dict[Path, int] = {}
        removed = self.evict()
        if removed:
            LOGGER.info("Evicted %d export cache file(s) at startup", len(removed))

    def lease(self, path: Path) -> None:
        """Protect one cached export while its response is streaming."""
        with self._lock:
            resolved = path.resolve()
            self._leases[resolved] = self._leases.get(resolved, 0) + 1

    def release(self, path: Path) -> None:
        """Release a download lease acquired by :meth:`lease`."""
        with self._lock:
            resolved = path.resolve()
            count = self._leases.get(resolved, 0) - 1
            if count > 0:
                self._leases[resolved] = count
            else:
                self._leases.pop(resolved, None)

    def evict(self) -> list[str]:
        """Drop old or over-budget archive files; active downloads stay."""
        with self._lock:
            protected = set(self._leases)
        return evict_export_cache(
            self.root,
            ttl_seconds=self.settings.export_ttl_seconds,
            max_bytes=self.settings.export_max_bytes,
            protected=protected,
        )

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
        explicit_shape = self._explicit_shape(config, model_params)
        pipeline, pipeline_error = self._pipeline_request(experiment_id)
        if pipeline is None and explicit_shape is None:
            detail = f"：{pipeline_error}" if pipeline_error else ""
            raise DomainError(
                "integration_precondition_failed",
                "实验缺少可重建的输入管线，也无法从训练配置推导曲线尺寸"
                "（early_cycle_threshold 与 charge_discharge_len）" + detail,
            )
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
        split_sha = validated.get("split_sha256")
        if not isinstance(split_sha, str) or not split_sha:
            split_sha = hashlib.sha256(str(validated.get("split_text") or "").encode()).hexdigest()
        source = {
            "config_sha256": hashlib.sha256(config_text.encode()).hexdigest(),
            "split_sha256": split_sha,
            "weights_sha256": weights.get("sha256") or _sha256(weights_path),
            "scaler_sha256": scaler_sha or _sha256(scaler_path),
        }
        if life_source is not None:
            source["life_class_scaler_sha256"] = life_source[1] or _sha256(life_source[0])
        early_cycles = explicit_shape[0] if explicit_shape is not None else None
        length = explicit_shape[1] if explicit_shape is not None else None
        request = {
            "provider_root": str(self.settings.provider_root),
            "model_type": model_type,
            "model_params": model_params,
            "weights_path": str(weights_path),
            "scaler_path": str(scaler_path),
            "life_class_scaler_path": (str(life_source[0]) if life_source is not None else None),
            "early_cycles": early_cycles,
            "length": length,
            "precision": precision,
            "experiment_id": experiment_id,
            "experiment_name": experiment.get("name"),
            "experiment_created_at": experiment.get("created_at"),
            "dataset": self._dataset_name(config),
            "pipeline": pipeline,
            "pipeline_error": pipeline_error,
            "source": source,
        }
        safe = _safe_name(str(experiment.get("name") or experiment_id))
        digest = export_digest(source)
        name = f"{safe}-{precision}-{digest}.zip"
        with self._lock:
            target = self.root / name
            if not target.is_file():
                work = self.root / ".work" / uuid.uuid4().hex
                work.mkdir(parents=True)
                try:
                    cwd = Path(pipeline["runtime_root"]) if pipeline is not None else None
                    self._run_worker(work, request, cwd)
                    self._write_docs(work, experiment, precision)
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
        removed = self.evict()
        if removed:
            LOGGER.info("Evicted %d export cache file(s) after an export", len(removed))
        return target, name

    @staticmethod
    def _explicit_shape(config: Record, model_params: Record) -> tuple[int, int] | None:
        """Legacy explicit curve dimensions, when the configuration still defines them."""
        factory = config.get("datafactory")
        params = factory.get("params") if isinstance(factory, dict) else None
        params = params if isinstance(params, dict) else {}
        early = params.get("early_cycle_threshold", model_params.get("early_cycle_threshold"))
        length = params.get("charge_discharge_len", model_params.get("charge_discharge_length"))
        if type(early) is not int or type(length) is not int or early < 1 or length < 1:
            return None
        return early, length

    def _pipeline_request(self, experiment_id: str) -> tuple[Record | None, str | None]:
        """Locate the finished run and describe the inputs needed to rebuild it."""
        try:
            with self.units() as unit:
                execution = unit.experiments.execution(experiment_id)
        except DomainError:
            return None, "实验没有可用的执行回执"
        prepared = execution.get("prepared")
        receipt = execution.get("receipt")
        receipt = receipt if isinstance(receipt, dict) else {}
        relative = prepared.get("directory_ref") if isinstance(prepared, dict) else None
        if not isinstance(relative, str) or not relative:
            relative = receipt.get("directory_ref")
        if not isinstance(relative, str) or not relative:
            return None, "执行回执缺少运行目录"
        run_directory = (self.settings.data_dir / relative).resolve()
        root = (self.settings.data_dir / "experiments").resolve()
        try:
            run_directory.relative_to(root)
        except ValueError:
            return None, "运行目录不在受管的实验目录中"
        if run_directory.is_symlink() or not run_directory.is_dir():
            return None, f"运行目录不存在：{run_directory}"
        config_path = run_directory / "config.yaml"
        if not config_path.is_file():
            return None, f"运行目录缺少 config.yaml：{run_directory}"
        experiment_root = experiment_directory(root, experiment_id)
        shared_workspace = receipt.get("workspace")
        if isinstance(shared_workspace, str):
            workspace = Path(shared_workspace).resolve()
            workspace_root = (self.settings.data_dir / "workspaces").resolve()
            if not workspace.is_relative_to(workspace_root):
                return None, "共享 workspace 不在受管目录中"
        else:
            workspace = experiment_root / "workspace"
        if workspace.is_symlink() or not workspace.is_dir():
            return None, f"实验 workspace 不存在：{workspace}"
        runtime_root = self.settings.data_dir / "training" / "plugins" / self.provider.revision()
        if runtime_root.is_symlink() or not runtime_root.is_dir():
            return None, f"训练运行时不存在：{runtime_root}"
        data_root = receipt.get("data_source_root")
        if not isinstance(data_root, str) or not Path(data_root).is_dir():
            legacy_pool = experiment_root / "data-pool"
            data_root = str(legacy_pool) if legacy_pool.is_dir() else None
        xq_root = receipt.get("xq_raw_root")
        if not isinstance(xq_root, str) or not Path(xq_root).is_dir():
            legacy_xq = workspace / "xq-raw"
            xq_root = str(legacy_xq) if legacy_xq.is_dir() else None
        allowed_roots = sorted(
            str(path.resolve()) for path in self.settings.source_roots.values() if path.is_dir()
        )
        return (
            {
                "config_path": str(config_path),
                "runtime_root": str(runtime_root),
                "data_root": data_root,
                "xq_raw_root": xq_root,
                "allowed_source_roots": allowed_roots,
            },
            None,
        )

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
            if item.get("name") == name and is_process_origin(item.get("origin")):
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

    def _run_worker(self, work: Path, request: Record, cwd: Path | None = None) -> None:
        request_path = work / "request.json"
        request_path.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        worker = self.provider.export_script()
        pipeline = request.get("pipeline")
        runtime_root = Path(pipeline["runtime_root"]) if isinstance(pipeline, dict) else None
        python_path = [str(self.settings.provider_root)]
        if runtime_root is not None:
            python_path.insert(0, str(runtime_root))
        environment = self.runtime.environment(
            {
                "PYTHONPATH": ":".join(python_path),
                "PYTHONDONTWRITEBYTECODE": "1",
            }
        )
        try:
            result = subprocess.run(
                [str(self.settings.training_python), str(worker), str(request_path)],
                cwd=cwd or self.settings.provider_root,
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
    ) -> None:
        metadata_path = work / "metadata.json"
        metadata = _read_json(metadata_path)
        (work / "infer.py").write_text(INFER_SCRIPT, encoding="utf-8")
        (work / "requirements.txt").write_text("numpy>=2.0\nonnxruntime>=1.20\n", encoding="utf-8")
        name = str(experiment.get("name") or experiment["id"])
        (work / "README.md").write_text(
            _readme(metadata, name=name, precision=precision),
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
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort


def metadata_for(model: Path) -> dict:
    path = model.with_name("metadata.json")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise SystemExit(f"Invalid metadata file: {path}")
    return value


def main() -> None:
    parser = argparse.ArgumentParser(description="Run BatteryLand ONNX inference")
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
    metadata = metadata_for(args.model)
    inputs = metadata.get("inputs")
    output = metadata.get("output")
    if not isinstance(inputs, dict) or not inputs or not isinstance(output, dict):
        raise SystemExit("metadata.json must describe model inputs and one output")
    output_name = output.get("name")
    if not isinstance(output_name, str) or not output_name:
        raise SystemExit("metadata.json output name is invalid")
    with np.load(args.input, allow_pickle=False) as data:
        feed = {}
        for name, spec in inputs.items():
            if not isinstance(spec, dict) or name not in data.files:
                raise SystemExit(f"Input NPZ is missing array: {name}")
            value = data[name]
            rank = len(spec.get("shape", []))
            if value.ndim != rank:
                raise SystemExit(f"{name}: expected {rank} dimensions, got {value.ndim}")
            for axis, dimension in enumerate(spec.get("shape", [])):
                if isinstance(dimension, int) and dimension > 0 and value.shape[axis] != dimension:
                    raise SystemExit(
                        f"{name}: axis {axis} must be {dimension}, got {value.shape[axis]}"
                    )
            try:
                feed[name] = value.astype(np.dtype(spec.get("dtype", "float32")), copy=False)
            except TypeError as error:
                raise SystemExit(f"{name}: invalid dtype in metadata") from error
        cell_ids = data["cell_ids"].tolist() if "cell_ids" in data.files else None
    first = next(iter(feed.values()))
    if first.ndim < 1 or first.shape[0] < 1:
        raise SystemExit("Input tensors need a non-empty batch axis")
    batch = first.shape[0]
    if any(value.shape[:1] != (batch,) for value in feed.values()):
        raise SystemExit("All input tensors must share the same batch size")
    if cell_ids is not None and len(cell_ids) != batch:
        raise SystemExit("cell_ids length must match the batch size")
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
    prediction = session.run([output_name], feed)[0]
    rank = len(output.get("shape", []))
    if prediction.ndim != rank:
        raise SystemExit(f"Unexpected output rank: {prediction.shape}")
    if prediction.ndim != 2 or prediction.shape[1] != 1:
        raise SystemExit(f"Expected [batch, 1] output, got {prediction.shape}")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.output.suffix.casefold() == ".npz":
        with args.output.open("xb") as stream:
            np.savez(stream, **{output_name: prediction})
    else:
        ids = cell_ids or [f"sample_{index + 1}" for index in range(prediction.shape[0])]
        with args.output.open("x", newline="", encoding="utf-8") as stream:
            writer = csv.writer(stream)
            writer.writerow(("sample_index", "cell_id", output_name))
            writer.writerows(
                (index + 1, ids[index], float(prediction[index, 0]))
                for index in range(prediction.shape[0])
            )
    print(f"Wrote {prediction.shape[0]} predictions: {args.output}")


if __name__ == "__main__":
    main()
'''


def _shape_text(shape: object) -> str:
    if not isinstance(shape, list) or not shape:
        return "[]"
    return "[" + ", ".join(str(item) for item in shape) + "]"


def _readme(metadata: Record, *, name: str, precision: str) -> str:
    inputs = metadata.get("inputs")
    inputs = inputs if isinstance(inputs, dict) else {}
    output = metadata.get("output")
    output = output if isinstance(output, dict) else {}
    scaler = metadata.get("eol_scaler")
    scaler = scaler if isinstance(scaler, dict) else {}
    export = metadata.get("export")
    export = export if isinstance(export, dict) else {}
    pipeline = metadata.get("pipeline")
    pipeline = pipeline if isinstance(pipeline, dict) else {}
    rows = "\n".join(
        f"| `{key}` | `{_shape_text(value.get('shape'))}` | `{value.get('dtype')}` |"
        for key, value in inputs.items()
        if isinstance(value, dict)
    )
    if scaler.get("applied_in_graph"):
        postprocessing = "模型输出已经是总寿命 cycles；label scaler 的 mean/scale 已折叠进计算图。"
    else:
        postprocessing = (
            "模型输出位于标准化空间，计算图没有折叠 label scaler。反标准化以及 scaler "
            "额外属性定义的变换必须由调用方完成；`metadata.json` 的 `eol_scaler` 记录了 "
            "`parameters` 与 `attributes`。"
        )
    verification = export.get("verification")
    verification = verification if isinstance(verification, dict) else {}
    checks = "\n".join(
        f"- `{item.get('batch')}`（batch={item.get('batch_size')}）："
        f"max abs={item.get('max_abs_error'):.6g}，"
        f"max relative={item.get('max_relative_error'):.6g}"
        for item in verification.get("batches", [])
        if isinstance(item, dict)
    )
    preprocessing = metadata.get("preprocessing")
    note = preprocessing.get("note") if isinstance(preprocessing, dict) else None
    model = metadata.get("model")
    model_type = model.get("type") if isinstance(model, dict) else None
    return f"""# {name} 模型部署包

由 BatteryLand 导出的自包含 ONNX 模型，精度 `{precision}`，模型类型 `{model_type}`。
导出使用 `{export.get("exporter")}` exporter，ONNX opset `{export.get("opset")}`，
示例批次大小 `{pipeline.get("batch_size")}`。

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

| 名称 | 形状 | dtype |
| --- | --- | --- |
{rows}

`batch` 是动态维。形状、dtype 和输入名称都取自本次导出实际使用的张量，不是按模型硬编码的。
{note or ""}

## 输出

`{output.get("name")}`：`{output.get("dtype")}` `{_shape_text(output.get("shape"))}`，
单位标记为 `{output.get("unit")}`。{postprocessing}

## 导出校验

{checks or "- 无"}

## 包内文件

- `model.onnx`：自包含推理模型
- `infer.py`：读取 `metadata.json` 的通用 ONNX Runtime 推理脚本
- `example_input.npz` / `expected_output.npz`：真实或回退示例输入与参考输出
- `metadata.json`：来源、输入输出、scaler 参数与属性、导出器和校验结果
- `source/`：原始配置、权重和 scaler，用于复现或重新导出
- `requirements.txt`：运行时依赖

示例只用于检查运行链路，不代表完整数据集精度。
"""
