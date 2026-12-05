from sqlalchemy.orm import Session

from batteryland.datasets.analysis.repository import SqlAnalysisRepository
from batteryland.datasets.assets.repository import SqlResourceRepository
from batteryland.datasets.catalog.repository import (
    SqlCatalogRepository,
    SqlLogicalDatasetRepository,
)
from batteryland.datasets.splits.repository import SqlSplitRepository
from batteryland.db.documents.repository import SqlDocumentRepository
from batteryland.experiments.artifacts.repository import SqlArtifactRepository
from batteryland.experiments.checkpoints.repository import SqlCheckpointRepository
from batteryland.experiments.components.repository import SqlComponentRepository
from batteryland.experiments.input_repository import SqlValidatedInputRepository
from batteryland.experiments.repository import SqlExperimentRepository
from batteryland.experiments.results.repository import SqlResultRepository
from batteryland.experiments.scheduler.repository import SqlWorkerRepository


class SqlUnitOfWork:
    def __init__(self, session: Session) -> None:
        self.resources = SqlResourceRepository(session)
        self.catalog = SqlCatalogRepository(session)
        self.logical_datasets = SqlLogicalDatasetRepository(session)
        self.validated_inputs = SqlValidatedInputRepository(session)
        self.workers = SqlWorkerRepository(session)
        self.documents = SqlDocumentRepository(session)
        self.splits = SqlSplitRepository(session)
        self.experiments = SqlExperimentRepository(session)
        self.artifacts = SqlArtifactRepository(session)
        self.checkpoints = SqlCheckpointRepository(session)
        self.components = SqlComponentRepository(session)
        self.results = SqlResultRepository(session)
        self.analysis = SqlAnalysisRepository(session)
