from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session


def replay_request(db: Session, model, request_key: UUID | None):
    if request_key is None:
        return None
    if db.get_bind().dialect.name == "postgresql":
        # Serialize both the lookup and insertion across API workers.
        lock_id = int.from_bytes(request_key.bytes[:8], "big", signed=True)
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": lock_id})
    return db.query(model).filter_by(request_key=str(request_key)).one_or_none()
