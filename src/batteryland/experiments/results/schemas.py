"""Response models for experiment results and their log stream."""

from batteryland.api.schemas import RequestModel


class Metric(RequestModel):
    epoch: int | None
    stage: str
    name: str
    value: float | None
    unit: str
    granularity: str


class Prediction(RequestModel):
    battery_id: str
    file_name: str
    prediction: float | None
    target: float | None
    granularity: str


class ResultSource(RequestModel):
    experiment_id: str
    result_version: int
    source_artifact_id: str
    source_hash: str


class Result(RequestModel):
    available: bool
    version: int | None
    best_epoch: int | None
    selection_rule: str | None = None
    selected_epoch: int | None = None
    reason: str | None
    metrics: list[Metric]
    predictions: list[Prediction]
    sources: list[ResultSource]
    warnings: list[str]


class LogChunk(RequestModel):
    stream: str
    text: str
    next_cursor: str
    eof: bool
    state: str
