"""Public experiment response models."""

from batteryland.common.http import ExperimentSummary, RequestModel

__all__ = ["ExperimentStatus", "ExperimentSummary"]


class ExperimentStatus(RequestModel):
    id: str
    state: str
    revision: int
    resolved_device: str | None
    actual_device: str | None
    actual_gpu_uuid: str | None
