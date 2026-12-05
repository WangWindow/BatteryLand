"""Deployment settings shared by the API and local maintenance commands."""

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_PROVIDER_ROOT = Path(__file__).resolve().parents[1] / "deeplatform"
DEFAULT_TRAINING_PYTHON = Path(__file__).resolve().parents[2] / ".venv-training/bin/python"
DEFAULT_SOURCE_ROOT = Path("/data/BatteryLife_Processed")
DEFAULT_ANALYSIS_WORKERS = 4
MAX_ANALYSIS_WORKERS = 16
DEFAULT_MAX_JOBS_PER_GPU = 1
DEFAULT_MIN_FREE_GPU_BYTES = 2 * 1024**3


def clamp_analysis_workers(value: int) -> int:
    """Keep the analysis pool within the documented 1..16 range."""
    return max(1, min(MAX_ANALYSIS_WORKERS, value))


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    source_roots: dict[str, Path] = field(default_factory=dict)
    provider_root: Path = DEFAULT_PROVIDER_ROOT
    training_python: Path = DEFAULT_TRAINING_PYTHON
    batterylife_root: Path | None = None
    component_limit: int = 1024 * 1024
    checkpoint_limit: int = 1024 * 1024 * 1024
    validation_secret: str = ""
    auto_index_catalog: bool = False
    catalog_scan_interval_seconds: int = 120
    analysis_wait_seconds: float = 20.0
    analysis_timeout_seconds: float = 900.0
    analysis_memory_limit_bytes: int = 8 * 1024**3
    analysis_workers: int = DEFAULT_ANALYSIS_WORKERS
    max_jobs_per_gpu: int = DEFAULT_MAX_JOBS_PER_GPU
    min_free_gpu_bytes: int = DEFAULT_MIN_FREE_GPU_BYTES

    def __post_init__(self) -> None:
        object.__setattr__(self, "analysis_workers", clamp_analysis_workers(self.analysis_workers))
        object.__setattr__(self, "max_jobs_per_gpu", max(1, self.max_jobs_per_gpu))
        object.__setattr__(self, "min_free_gpu_bytes", max(0, self.min_free_gpu_bytes))

    @classmethod
    def from_env(cls, data_dir: Path | None = None) -> Settings:
        default_roots = (
            {"battery_life": str(DEFAULT_SOURCE_ROOT)} if DEFAULT_SOURCE_ROOT.is_dir() else {}
        )
        roots = json.loads(os.environ.get("BATTERYLAND_SOURCE_ROOTS", json.dumps(default_roots)))
        if not isinstance(roots, dict) or not all(
            isinstance(key, str) and isinstance(value, str) for key, value in roots.items()
        ):
            raise ValueError("BATTERYLAND_SOURCE_ROOTS must map aliases to directory paths")
        try:
            analysis_workers = int(
                os.environ.get("BATTERYLAND_ANALYSIS_WORKERS", str(DEFAULT_ANALYSIS_WORKERS))
            )
        except ValueError:
            analysis_workers = DEFAULT_ANALYSIS_WORKERS
        try:
            max_jobs_per_gpu = int(
                os.environ.get("BATTERYLAND_MAX_JOBS_PER_GPU", str(DEFAULT_MAX_JOBS_PER_GPU))
            )
        except ValueError:
            max_jobs_per_gpu = DEFAULT_MAX_JOBS_PER_GPU
        try:
            min_free_gpu_bytes = int(
                os.environ.get("BATTERYLAND_MIN_FREE_GPU_BYTES", str(DEFAULT_MIN_FREE_GPU_BYTES))
            )
        except ValueError:
            min_free_gpu_bytes = DEFAULT_MIN_FREE_GPU_BYTES
        provider = os.environ.get("BATTERYLAND_PROVIDER_ROOT")
        training_python = os.environ.get("BATTERYLAND_TRAINING_PYTHON")
        batterylife_root = os.environ.get("BATTERYLAND_BATTERYLIFE_ROOT")
        return cls(
            data_dir=(data_dir or Path(os.environ.get("BATTERYLAND_DATA_DIR", "var"))).resolve(),
            source_roots={key: Path(value).resolve() for key, value in roots.items()},
            provider_root=Path(provider).resolve() if provider else DEFAULT_PROVIDER_ROOT,
            training_python=(
                Path(os.path.abspath(os.path.expanduser(training_python)))
                if training_python
                else DEFAULT_TRAINING_PYTHON
            ),
            batterylife_root=Path(batterylife_root).resolve() if batterylife_root else None,
            validation_secret=os.environ.get("BATTERYLAND_VALIDATION_SECRET", ""),
            auto_index_catalog=os.environ.get("BATTERYLAND_AUTO_INDEX_CATALOG", "1") != "0",
            catalog_scan_interval_seconds=max(
                15, int(os.environ.get("BATTERYLAND_CATALOG_SCAN_INTERVAL_SECONDS", "120"))
            ),
            analysis_workers=clamp_analysis_workers(analysis_workers),
            max_jobs_per_gpu=max_jobs_per_gpu,
            min_free_gpu_bytes=min_free_gpu_bytes,
        )
