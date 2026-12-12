"""Typed response contracts for the former dictionary endpoints."""

from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from batteryland.analysis.domain_shift.schemas import (
    DomainShiftAnalysis,
    DomainShiftCacheStatus,
    DomainShiftDistribution,
    DomainShiftJob,
)
from batteryland.analysis.single_model.schemas import SohCurvesResult
from batteryland.api.app import create_app
from batteryland.api.schemas import Envelope, SchedulerNode
from batteryland.datasets.assets.schemas import BatteryFacets
from batteryland.datasets.batteries.schemas import CycleSample, IncrementalCapacity

PAYLOADS: dict[str, dict[str, Any]] = {
    "cache": {
        "items": [
            {
                "source_id": "source-1",
                "name": "源数据集",
                "cached_files": 1,
                "total_files": 3,
                "missing_files": 2,
            }
        ],
        "missing_files": 2,
    },
    "job": {
        "id": "job-1",
        "state": "queued",
        "source_ids": ["source-1"],
        "source_names": {"source-1": "源数据集"},
        "stride": 1,
        "workers": 1,
        "feature_space": "physical",
        "model": None,
        "done": 0,
        "total": 0,
        "current_file": None,
        "built": 0,
        "failed": [["source-1", "a.pkl", "DomainError: 提取结果为空"]],
        "error": None,
        "created_at": "2026-01-01T00:00:00+00:00",
        "updated_at": "2026-01-01T00:00:00+00:00",
    },
    "analysis": {
        "analysis_run_id": "run-1",
        "summary": {
            "source_count": 1,
            "target_count": 1,
            "feature_count": 2,
            "sample_count": 10,
            "sample_unit": "循环",
        },
        "representation": {"feature_space": "physical", "model": None},
        "datasets": [
            {
                "source_id": "source-1",
                "name": "源数据集",
                "domain": "源域",
                "cells": 2,
                "samples": 10,
                "extracted_cycles": 20,
                "nominal_capacity_range": "1.90 – 2.00",
                "temperature_coverage": 1.0,
            }
        ],
        "features": [{"name": "voltage_mean", "group": "电压统计"}],
        "dropped_features": [{"feature": "constant", "reason": "常数特征"}],
        "pca": {
            "points": [
                {
                    "dataset": "source-1",
                    "dataset_name": "源数据集",
                    "domain": "源域",
                    "cell_uid": "source-1/a",
                    "pc1": 0.1,
                    "pc2": -0.2,
                }
            ],
            "explained_variance": [0.7, 0.3],
            "loadings": {"PC1": [{"feature": "voltage_mean", "loading": 0.5}]},
        },
        "shift": [
            {
                "feature": "voltage_mean",
                "group": "电压统计",
                "source_mean": 3.5,
                "target_mean": 3.6,
                "source_std": 0.1,
                "target_std": 0.2,
                "wd_norm": 0.5,
                "smd": 0.4,
                "n_source": 5,
                "n_target": 5,
            }
        ],
        "pairwise": [
            {
                "source_id": "source-1",
                "source_name": "源数据集",
                "target_id": "target-1",
                "target_name": "目标数据集",
                "mean_distance": 0.5,
            }
        ],
    },
    "distribution": {
        "feature": "voltage_mean",
        "series": [
            {
                "key": "source-1",
                "label": "源数据集",
                "points": [{"x": 3.5, "y": 4}],
            }
        ],
        "trend_series": [
            {
                "key": "source-1",
                "label": "源数据集",
                "points": [{"x": 1.0, "y": 3.5}],
            }
        ],
        "box_statistics": [
            {
                "key": "source-1",
                "label": "源数据集",
                "min": 3.4,
                "q1": 3.45,
                "median": 3.5,
                "q3": 3.55,
                "max": 3.6,
            }
        ],
        "statistics": [
            {
                "source_id": "source-1",
                "name": "源数据集",
                "count": 5,
                "mean": 3.5,
                "std": None,
                "min": 3.4,
                "q1": 3.45,
                "median": 3.5,
                "q3": 3.55,
                "max": 3.6,
            }
        ],
    },
    "soh": {
        "source_name": "源数据集",
        "items": [
            {
                "battery_id": "battery-1",
                "file_name": "a.pkl",
                "cell_id": "cell-a",
                "points": [{"cycle": 1.0, "soh": 1.0}],
            }
        ],
        "warnings": [],
    },
    "samples": {
        "index": 0,
        "number": 1,
        "point_count": 4,
        "sample_indices": [0, 1, 2, 3],
        "duration_min": 1.0,
        "points": [[0.0, 3.1, 1.0, 0.1, 0.0, None]],
        "time_unit": "min",
        "features": {
            "basis": "all_original_samples",
            "voltage_valid_points": 4,
            "voltage_min_V": 3.1,
            "voltage_max_V": 3.4,
            "voltage_span_V": 0.3,
            "current_valid_points": 4,
            "current_abs_peak_A": 1.0,
            "temperature_valid_points": 4,
            "temperature_min_C": 25.0,
            "temperature_max_C": 25.3,
            "temperature_span_C": 0.3,
            "discharge_capacity_valid_points": 4,
            "max_discharge_capacity_Ah": 0.4,
            "charge_capacity_valid_points": 4,
            "max_charge_capacity_Ah": 0.4,
        },
        "content_sha256": "a" * 64,
    },
    "incremental": {
        "index": 0,
        "number": 1,
        "method": {
            "basis": "all_original_samples",
            "voltage_bin_V": 0.005,
            "smoothing_bins": 5,
            "minimum_samples": 30,
            "minimum_derivative_bins": 20,
            "current_tolerance_fraction": 0.1,
            "discharge_sign": "-dQ/dV",
        },
        "charge": {
            "status": "unavailable",
            "reason": "采样数组长度不一致，或总采样少于 30 点",
            "sample_count": 0,
            "voltage_span_V": 0.0,
            "voltage_range_V": None,
            "derivative_bins": 0,
            "points": [],
        },
        "discharge": {
            "status": "ready",
            "reason": None,
            "sample_count": 30,
            "voltage_span_V": 0.1,
            "voltage_range_V": [3.0, 4.0],
            "derivative_bins": 20,
            "points": [[3.0025, 0.5]],
        },
        "content_sha256": "b" * 64,
    },
    "facets": {
        "values": {"chemistry": ["LFP", "NMC"]},
        "ranges": {"temperature_c": {"min": 25.0, "max": 35.0}},
    },
    "node": {
        "id": "node-1",
        "last_seen_at": "2026-01-01T00:00:00+00:00",
        "resources": {
            "cpu_percent": 12.5,
            "memory_total": 34359738368,
            "memory_available": 21474836480,
            "gpus": [
                {
                    "cuda_index": 0,
                    "uuid": "GPU-0",
                    "total_bytes": 25769803776,
                    "free_bytes": 17179869184,
                    "memory_used_bytes": 8589934592,
                    "utilization_percent": 45.0,
                    "process_pids": [123],
                    "slots_total": 4,
                    "slots_used": 2,
                    "reason": None,
                }
            ],
            "reason": None,
        },
    },
}


def envelope(model: Any, data: Any, *, exclude_unset: bool = False) -> dict[str, Any]:
    return (
        Envelope[model]
        .model_validate({"data": data})
        .model_dump(mode="json", exclude_unset=exclude_unset)
    )


@pytest.mark.parametrize(
    ("path", "method", "component"),
    [
        ("/api/v1/domain-shift/cache/status", "post", "Envelope_DomainShiftCacheStatus_"),
        ("/api/v1/domain-shift/jobs", "post", "Envelope_DomainShiftJob_"),
        ("/api/v1/domain-shift/jobs/{job_id}", "get", "Envelope_DomainShiftJob_"),
        ("/api/v1/domain-shift/analysis", "post", "Envelope_DomainShiftAnalysis_"),
        ("/api/v1/domain-shift/distribution", "post", "Envelope_DomainShiftDistribution_"),
        ("/api/v1/single-model/soh-curves", "post", "Envelope_SohCurvesResult_"),
        (
            "/api/v1/batteries/{battery_id}/cycles/{cycle}/samples",
            "get",
            "Envelope_CycleSample_",
        ),
        (
            "/api/v1/batteries/{battery_id}/cycles/{cycle}/incremental-capacity",
            "get",
            "Envelope_IncrementalCapacity_",
        ),
        ("/api/v1/batteries/facets", "get", "Envelope_BatteryFacets_"),
        ("/api/v1/scheduler/resources", "get", "Envelope_list_SchedulerNode__"),
    ],
)
def test_typed_operations_reference_their_response_models(
    settings, path: str, method: str, component: str
) -> None:
    schema = create_app(settings).openapi()
    operation = schema["paths"][path][method]
    response = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert response["$ref"] == f"#/components/schemas/{component}"
    assert component in schema["components"]["schemas"]


def test_scheduler_contract_uses_the_shared_state_and_resource_models(settings) -> None:
    schema = create_app(settings).openapi()
    schemas = schema["components"]["schemas"]
    assert schemas["SchedulerJob"]["properties"]["state"]["enum"] == [
        "queued",
        "starting",
        "running",
        "stopping",
        "pausing",
        "paused",
        "needs_reconciliation",
        "succeeded",
        "failed",
        "cancelled",
        "stopped",
    ]
    resources = schemas["SchedulerNode"]["properties"]["resources"]
    assert resources["$ref"] == "#/components/schemas/SchedulerNodeResources"
    gpus = schemas["SchedulerNodeResources"]["properties"]["gpus"]
    assert gpus["items"]["$ref"] == "#/components/schemas/SchedulerGpuResources"


def test_domain_shift_cache_and_job_responses_keep_their_json(
    client: TestClient, monkeypatch
) -> None:
    service = client.app.state.container.domain_shift
    monkeypatch.setattr(service, "cache_status", lambda *args: PAYLOADS["cache"])
    status = client.post(
        "/api/v1/domain-shift/cache/status",
        json={"source_ids": [str(uuid4())], "stride": 1},
    )
    assert status.status_code == 200
    assert status.json() == envelope(DomainShiftCacheStatus, PAYLOADS["cache"])

    monkeypatch.setattr(service, "start_build", lambda *args: PAYLOADS["job"])
    build = client.post(
        "/api/v1/domain-shift/jobs",
        json={"source_ids": [str(uuid4())], "stride": 1, "workers": 1},
    )
    assert build.status_code == 200
    assert build.json() == envelope(DomainShiftJob, PAYLOADS["job"])

    monkeypatch.setattr(service, "get_job", lambda *args: PAYLOADS["job"])
    job = client.get(f"/api/v1/domain-shift/jobs/{uuid4()}")
    assert job.status_code == 200
    assert job.json() == envelope(DomainShiftJob, PAYLOADS["job"])


def test_domain_shift_physical_analysis_omits_the_model_block(
    client: TestClient, monkeypatch
) -> None:
    runs = client.app.state.container.analysis_runs
    monkeypatch.setattr(runs, "run_domain_shift", lambda *args: PAYLOADS["analysis"])
    response = client.post(
        "/api/v1/domain-shift/analysis",
        json={"source_ids": [str(uuid4())], "target_ids": [str(uuid4())]},
    )
    assert response.status_code == 200
    body = response.json()
    assert body == envelope(DomainShiftAnalysis, PAYLOADS["analysis"], exclude_unset=True)
    assert "model_analysis" not in body["data"]
    assert "model_type" not in body["data"]["representation"]


def test_domain_shift_model_analysis_and_distribution_keep_their_json(
    client: TestClient, monkeypatch
) -> None:
    model_analysis = {
        "method": "pca",
        "points": [
            {
                "dataset": "source-1",
                "dataset_name": "源数据集",
                "domain": "源域",
                "cell_uid": "source-1/a",
                "cycle_number": 1,
                "x": 0.0,
                "y": 0.0,
            }
        ],
        "input_dimensions": 3,
        "pooled_dimensions": 3,
        "pca_dimensions": 2,
        "perplexity": None,
        "explained_variance": [0.8, 0.2],
        "similarities": [
            {
                "target_id": "target-1",
                "target_name": "目标数据集",
                "samples": 2,
                "centroid_cosine_distance": None,
                "mean_nearest_source_distance": 0.1,
                "outside_source_fraction": None,
            }
        ],
        "matches": [
            {
                "target_id": "target-1",
                "target_name": "目标数据集",
                "cell_uid": "target-1/c",
                "nearest_source_id": "source-1",
                "nearest_source_name": "源数据集",
                "nearest_source_cell_uid": "source-1/a",
                "cosine_distance": 0.1,
                "outside_source": None,
            }
        ],
        "reference_threshold": None,
        "warnings": ["样本量较小"],
    }
    payload = {
        **PAYLOADS["analysis"],
        "representation": {
            "feature_space": "model",
            "model": {"model_type": "TestEncoder", "parameters": {}, "initialization_seed": 42},
            "model_type": "TestEncoder",
            "checkpoint_name": "随机初始化",
            "weight_sha256": None,
            "weight_source": "random",
            "initialization_seed": 42,
        },
        "model_analysis": model_analysis,
    }
    runs = client.app.state.container.analysis_runs
    monkeypatch.setattr(runs, "run_domain_shift", lambda *args: payload)
    response = client.post(
        "/api/v1/domain-shift/analysis",
        json={"source_ids": [str(uuid4())], "target_ids": [str(uuid4())]},
    )
    assert response.status_code == 200
    assert response.json() == envelope(DomainShiftAnalysis, payload, exclude_unset=True)

    service = client.app.state.container.domain_shift
    monkeypatch.setattr(service, "distribution", lambda *args: PAYLOADS["distribution"])
    distribution = client.post(
        "/api/v1/domain-shift/distribution",
        json={
            "source_ids": [str(uuid4())],
            "target_ids": [str(uuid4())],
            "feature": "voltage_mean",
            "bins": 20,
        },
    )
    assert distribution.status_code == 200
    assert distribution.json() == envelope(DomainShiftDistribution, PAYLOADS["distribution"])


def test_single_model_soh_curves_keep_their_json(client: TestClient, monkeypatch) -> None:
    service = client.app.state.container.single_model
    monkeypatch.setattr(service, "soh_curves", lambda *args: PAYLOADS["soh"])
    response = client.post(
        "/api/v1/single-model/soh-curves",
        json={"dataset_name": "源数据集", "file_names": ["a.pkl"]},
    )
    assert response.status_code == 200
    assert response.json() == envelope(SohCurvesResult, PAYLOADS["soh"])


def test_cycle_samples_and_incremental_capacity_keep_their_json(
    client: TestClient, monkeypatch
) -> None:
    service = client.app.state.container.battery_analysis
    battery_id = str(uuid4())
    monkeypatch.setattr(service, "samples", lambda *args: ("ready", PAYLOADS["samples"]))
    samples = client.get(f"/api/v1/batteries/{battery_id}/cycles/1/samples")
    assert samples.status_code == 200
    assert samples.json() == envelope(CycleSample, PAYLOADS["samples"])

    monkeypatch.setattr(
        service, "incremental_capacity", lambda *args: ("ready", PAYLOADS["incremental"])
    )
    full = client.get(f"/api/v1/batteries/{battery_id}/cycles/1/incremental-capacity")
    assert full.status_code == 200
    assert full.json() == envelope(IncrementalCapacity, PAYLOADS["incremental"], exclude_unset=True)

    filtered = {
        key: PAYLOADS["incremental"][key] for key in ("index", "number", "method", "charge")
    } | {"phase": "charge"}
    monkeypatch.setattr(service, "incremental_capacity", lambda *args: ("ready", filtered))
    phase = client.get(
        f"/api/v1/batteries/{battery_id}/cycles/1/incremental-capacity",
        params={"phase": "charge"},
    )
    assert phase.status_code == 200
    assert phase.json() == envelope(IncrementalCapacity, filtered, exclude_unset=True)
    assert "discharge" not in phase.json()["data"]
    assert "content_sha256" not in phase.json()["data"]


def test_facets_and_scheduler_resources_keep_their_json(client: TestClient, monkeypatch) -> None:
    resources = client.app.state.container.resources
    monkeypatch.setattr(resources, "battery_facets", lambda *args: PAYLOADS["facets"])
    facets = client.get("/api/v1/batteries/facets")
    assert facets.status_code == 200
    assert facets.json() == envelope(BatteryFacets, PAYLOADS["facets"])

    scheduler = client.app.state.container.scheduler
    monkeypatch.setattr(scheduler, "resources", lambda: [PAYLOADS["node"]])
    nodes = client.get("/api/v1/scheduler/resources")
    assert nodes.status_code == 200
    assert nodes.json() == envelope(list[SchedulerNode], [PAYLOADS["node"]])
    assert nodes.json()["data"][0]["resources"]["gpus"][0]["process_pids"] == [123]
