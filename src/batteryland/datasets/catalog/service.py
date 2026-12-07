"""Read the background asset-catalog synchronization state."""

from batteryland.db.contracts import Record, UnitOfWorkFactory


class CatalogStatusService:
    """Application service for the catalog status endpoint."""

    def __init__(self, units: UnitOfWorkFactory) -> None:
        self.units = units

    def status(self) -> Record:
        with self.units() as unit:
            return unit.catalog.status()
