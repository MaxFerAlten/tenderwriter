"""
TenderWriter — Celery Configuration

Async task queue using Redis as broker and result backend.
"""

from celery import Celery
from celery.schedules import crontab
from celery.signals import worker_process_init

from app.config import settings

celery_app = Celery(
    "tenderwriter",
    broker=settings.redis_url,
    backend=settings.redis_url,
    include=["app.tasks"],
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    task_track_started=True,
    task_time_limit=3600,
    task_soft_time_limit=3000,
    worker_prefetch_multiplier=1,
    worker_max_tasks_per_child=50,
    result_expires=86400,
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    # Redis redelivers unacked tasks after visibility_timeout (default 3600s).
    # Graphfy enrichment runs up to ~7500s (time_limit set at dispatch), so a
    # default-window task can be picked up twice by two pool workers; raise the
    # window above the longest task to prevent duplicate concurrent runs.
    broker_transport_options={"visibility_timeout": 14400},
    task_routes={
        "app.tasks.index_document_task": {
            "queue": settings.ingestion_queue_name,
            "routing_key": settings.ingestion_queue_name,
        },
    },
)


@worker_process_init.connect
def _warm_ingestion_worker_process(**_kwargs) -> None:
    from app.ingestion.worker import warm_ingestion_worker

    warm_ingestion_worker()

celery_app.conf.beat_schedule = {
    "cleanup-old-documents": {
        "task": "app.tasks.cleanup_old_documents",
        "schedule": crontab(hour=2, minute=0),
    },
    "cleanup-expired-otp": {
        "task": "app.tasks.cleanup_expired_otp",
        "schedule": crontab(hour=3, minute=0),
    },
}
