"""Persistence for content-addressed analyses and per-cycle projections.

The concrete repository is assembled from mixins so each concern (content,
status, job state, classification read models) lives in its own module while
``SqlUnitOfWork`` keeps constructing one ``SqlAnalysisRepository``.
"""

from sqlalchemy.orm import Session

from batteryland.datasets.analysis.classification_rows import AnalysisClassificationRepository
from batteryland.datasets.analysis.content import AnalysisContentRepository
from batteryland.datasets.analysis.job_state import AnalysisJobStateRepository
from batteryland.datasets.analysis.status import AnalysisStatusRepository


class SqlAnalysisRepository(
    AnalysisContentRepository,
    AnalysisStatusRepository,
    AnalysisJobStateRepository,
    AnalysisClassificationRepository,
):
    """Keep writes to a single upsert statement so SQLite snapshots cannot deadlock."""

    def __init__(self, session: Session) -> None:
        self.session = session
