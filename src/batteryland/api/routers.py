"""Register every API router in the order the OpenAPI document exposes them."""

from fastapi import FastAPI

from batteryland.analysis.domain_shift.routes import router as domain_shift_router
from batteryland.analysis.single_model.routes import router as single_model_router
from batteryland.api.scheduler_routes import jobs_router as scheduler_jobs_router
from batteryland.api.scheduler_routes import router as scheduler_router
from batteryland.api.service_routes import router as service_router
from batteryland.audit.routes import router as operation_logs_router
from batteryland.datasets.assets.routes import router as resources_router
from batteryland.datasets.batteries.audit.routes import router as battery_audit_router
from batteryland.datasets.batteries.routes import router as battery_analysis_router
from batteryland.datasets.catalog.logical_routes import router as logical_datasets_router
from batteryland.datasets.catalog.selection_routes import router as selections_router
from batteryland.datasets.catalog.status_routes import router as catalog_status_router
from batteryland.datasets.splits.routes import router as splits_router
from batteryland.experiments.artifacts.export.routes import router as exports_router
from batteryland.experiments.artifacts.routes import router as artifacts_router
from batteryland.experiments.checkpoints.routes import router as checkpoints_router
from batteryland.experiments.components.routes import router as components_router
from batteryland.experiments.federated_rooms_routes import router as federated_rooms_router
from batteryland.experiments.results.routes import router as results_router
from batteryland.experiments.routes import router as validated_experiments_router
from batteryland.experiments.training.routes import router as training_router
from batteryland.federated_server.routes import router as federated_server_router

API_PREFIX = "/api/v1"

# OpenAPI path keys follow registration order; edit this list only together with
# a contract diff.  Static battery analysis paths must match before
# /batteries/{battery_id}.
ROUTERS = (
    battery_analysis_router,
    battery_audit_router,
    operation_logs_router,
    resources_router,
    catalog_status_router,
    logical_datasets_router,
    selections_router,
    splits_router,
    scheduler_router,
    scheduler_jobs_router,
    components_router,
    artifacts_router,
    checkpoints_router,
    results_router,
    domain_shift_router,
    single_model_router,
    validated_experiments_router,
    exports_router,
    training_router,
    federated_server_router,
    federated_rooms_router,
    service_router,
)


def register_routers(app: FastAPI) -> None:
    """Include the domain routers in contract order."""
    for router in ROUTERS:
        app.include_router(router, prefix=API_PREFIX)
