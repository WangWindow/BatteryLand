from pathlib import Path

from alembic import context

from batteryland.db.models import Base

connection = context.config.attributes["connection"]
if "data_dir" not in context.config.attributes:
    # Direct ``alembic`` use (tests, maintenance scripts) gets the data directory
    # from the database filename; ``Database.initialize`` passes it explicitly.
    database = connection.engine.url.database
    if database and database != ":memory:":
        context.config.attributes["data_dir"] = str(Path(database).resolve().parent)
context.configure(connection=connection, target_metadata=Base.metadata, render_as_batch=True)
with context.begin_transaction():
    context.run_migrations()
