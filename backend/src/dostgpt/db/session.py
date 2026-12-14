"""SQLAlchemy engine and session lifecycle management."""

from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

from dostgpt.core.config import get_settings


@lru_cache(maxsize=1)
def get_engine() -> Engine:
    """Create a pooled SQLAlchemy engine.

    `pool_pre_ping=True` tests idle connections before checkout, preventing
    dropped-connection errors when serverless Postgres (e.g., Neon) scales to zero.
    """
    settings = get_settings()
    return create_engine(
        settings.database_url,
        pool_pre_ping=True,
        pool_size=5,
        max_overflow=10,
    )


def get_session_factory() -> sessionmaker[Session]:
    """Return a configured sessionmaker bound to the shared engine."""
    return sessionmaker(bind=get_engine(), autoflush=False, expire_on_commit=False)


@contextmanager
def get_session() -> Iterator[Session]:
    """Provide a transactional database session scope."""
    session = get_session_factory()()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
