from sqlalchemy.orm import Session

from batteryland.analysis.runs.repository import SqlAnalysisRunRepository
from batteryland.audit.repository import SqlOperationLogRepository
from batteryland.bundles.repository import SqlBundleRepository
from batteryland.datasets.analysis.repository import SqlAnalysisRepository
from batteryland.datasets.assets.repository import SqlResourceRepository
from batteryland.datasets.catalog.repository import (
    SqlCatalogRepository,
    SqlLogicalDatasetRepository,
)
from batteryland.datasets.federated.repository import SqlFederatedSplitRepository
from batteryland.datasets.splits.repository import SqlSplitRepository
from batteryland.db.documents.repository import SqlDocumentRepository
from batteryland.experiments.artifacts.repository import SqlArtifactRepository
from batteryland.experiments.checkpoints.repository import SqlCheckpointRepository
from batteryland.experiments.components.repository import SqlComponentRepository
from batteryland.experiments.input_repository import SqlValidatedInputRepository
from batteryland.experiments.repository import SqlExperimentRepository
from batteryland.experiments.results.repository import SqlResultRepository


class SqlUnitOfWork:
    def __init__(self, session: Session) -> None:
        self.session = session
        self.resources = SqlResourceRepository(session)
        self.catalog = SqlCatalogRepository(session)
        self.logical_datasets = SqlLogicalDatasetRepository(session)
        self.validated_inputs = SqlValidatedInputRepository(session)
        self.documents = SqlDocumentRepository(session)
        self.splits = SqlSplitRepository(session)
        self.federated_splits = SqlFederatedSplitRepository(session)
        self.experiments = SqlExperimentRepository(session)
        self.artifacts = SqlArtifactRepository(session)
        self.checkpoints = SqlCheckpointRepository(session)
        self.components = SqlComponentRepository(session)
        self.results = SqlResultRepository(session)
        self.analysis = SqlAnalysisRepository(session)
        self.analysis_runs = SqlAnalysisRunRepository(session)
        self.operation_logs = SqlOperationLogRepository(session)
        self.bundles = SqlBundleRepository(session)
