"""
TenderWriter — Application Configuration

All settings are loaded from environment variables with sensible defaults.
"""

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings

UNSAFE_DEFAULTS = [
    "changeme_app_secret_key",
    "changeme_pg_password",
    "changeme_neo4j_password",
    "changeme_minio_password",
    "changeme_oo_jwt_secret",
    "changeme",
    "secret",
]


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    # --- App ---
    app_name: str = "TenderWriter"
    app_version: str = "0.1.0"
    app_debug: bool = False
    app_secret_key: str = ""
    cors_origins: str = "http://localhost:5173,http://localhost:3000"

    # --- Localization ---
    # Default language for engine prompts and user-facing guardrail messages.
    # Read from the TENDERWRITER_LOCALE env var; supports "it" (default) or "en".
    default_locale: str = Field(default="it", validation_alias="TENDERWRITER_LOCALE")

    # --- Auth ---
    auth_provider: str = "legacy"  # "legacy" | "keycloak" | "hybrid"
    admin_username: str = "admin@admin.com"
    admin_password: str = ""
    admin_enabled: bool = True

    # --- Keycloak OIDC (used when auth_provider=keycloak|hybrid) ---
    keycloak_url: str = "http://localhost:8180"  # Browser/public Keycloak base URL (issuer/logout)
    keycloak_internal_url: str = "http://keycloak:8080"  # Internal Docker URL for JWKS validation
    keycloak_realm: str = "tenderwriter"  # Keycloak realm name
    keycloak_client_id: str = "tw-frontend"  # OIDC client ID for token audience / azp

    # --- PostgreSQL ---
    database_url: str = ""
    db_schema_bootstrap_mode: str = "alembic"  # alembic | metadata_compat

    # --- Qdrant ---
    qdrant_host: str = "localhost"
    qdrant_port: int = 6333
    qdrant_api_key: str = ""
    qdrant_collection_prefix: str = "tw_"

    # --- Neo4j ---
    neo4j_uri: str = "bolt://localhost:7687"
    neo4j_user: str = "neo4j"
    neo4j_password: str = ""

    # --- Ollama (DEPRECATED - use llama_server instead) ---
    ollama_base_url: str = "http://localhost:11434"
    ollama_model: str = "llama3:8b"
    ollama_timeout: int = 120

    # --- Llama Server (for RAG/TenderWriter) ---
    llama_server_url: str = "http://llama-tender:8080/v1"
    llama_model: str = "qwen2.5-coder-7b"
    llama_timeout: int = 1200  # 20 minutes for slow CPU inference
    llama_max_tokens: int = 256
    llama_temperature: float = 0.3
    llama_stop_tokens: str = "</s>,<|im_end|>,<|endoftext|>"
    # Bearer token for the default reasoning server (empty = no Authorization header).
    llama_api_key: str = ""

    # --- Privacy Gateway / External LLM Routing ---
    anonymizer_enabled: bool = False
    anonymizer_url: str = "http://tw-anonymizer:8090"
    anonymizer_timeout: float = 8.0
    anonymizer_admin_token: str = "tw-anonymizer-admin-token-change-me"
    anonymizer_max_retries: int = 2
    anonymizer_circuit_breaker_threshold: int = 3
    anonymizer_circuit_open_seconds: float = 30.0
    external_llm_url: str = ""
    external_llm_model: str = ""
    external_llm_api_key: str = ""
    # Local OpenAI-compatible endpoints may bypass the anonymizer when enabled.
    external_llm_local_bypass_anonymizer: bool = True
    external_llm_local_hosts: str = "127.0.0.1,localhost,host.docker.internal,::1"
    copilot_cli_url: str = "http://host.docker.internal:8091"
    copilot_cli_secret: str = ""
    copilot_auth_mode: str = "session"

    # --- Embeddings ---
    embedding_model: str = "BAAI/bge-base-en-v1.5"
    embedding_device: str = "cpu"
    embedding_batch_size: int = 32

    # --- Ingestion acceleration ---
    ingestion_queue_name: str = "ingestion_gpu"
    ingestion_pdf_native_text_min_chars: int = 80
    ingestion_pdf_table_score_threshold: float = 0.7
    ingestion_pdf_hi_res_group_size: int = 8
    ingestion_pdf_table_detection_enabled: bool = True
    ingestion_model_warmup_enabled: bool = True
    ingestion_require_gpu: bool = False
    ingestion_allow_cpu_fallback: bool = True

    # --- Re-Ranker ---
    reranker_model: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"

    # --- MinIO ---
    minio_endpoint: str = "localhost:9000"
    minio_access_key: str = "minioadmin"
    minio_secret_key: str = ""
    minio_bucket: str = "tenderwriter"
    minio_chat_bucket: str = "tenderwriter-chat"
    minio_secure: bool = False

    # --- Redis ---
    redis_url: str = "redis://localhost:6379/0"
    redis_socket_timeout_seconds: float = 5.0
    redis_connect_timeout_seconds: float = 5.0
    redis_health_check_interval_seconds: int = 30

    # --- SMTP (Email) --- REALI
    # smtp_host: str = ""
    # smtp_port: int = 587
    # smtp_user: str = ""
    # smtp_password: str = ""
    # smtp_from: str = "noreply@tenderwriter.ai"
    # smtp_tls: bool = True

    # --- SMTP (Email) --- MAILPIT TEST
    smtp_host: str = "mailpit"  # nome service nel docker-compose
    smtp_port: int = 1025  # SMTP di Mailpit
    smtp_user: str = ""  # non serve
    smtp_password: str = ""  # non serve
    smtp_from: str = "noreply@tenderwriter.ai"
    smtp_tls: bool = False  # niente TLS su 1025

    # --- RAG Pipeline ---
    rag_top_k_dense: int = 20
    rag_top_k_sparse: int = 20
    rag_top_k_graph: int = 10
    rag_top_k_final: int = 5
    rag_rrf_k: int = 60
    rag_dense_weight: float = 0.4
    rag_sparse_weight: float = 0.3
    rag_graph_weight: float = 1.5
    rag_retrieval_version: str = "v1"
    rag_graphify_enrichment_enabled: bool = False
    rag_graphify_cli_timeout_s: int = 900
    rag_graphify_min_active_confidence: float = 0.92
    rag_graphify_expose_review_in_prompt: bool = False
    rag_inference_accumulator_enabled: bool = False
    rag_inference_accumulator_min_coverage: float = 0.85
    rag_inference_accumulator_gap_passes: int = 1
    rag_inference_accumulator_max_sources: int = 24
    requirement_extraction_llm_v2_enabled: bool = False
    requirement_extraction_llm_v2_rollout_percent: int = 100
    requirement_extraction_llm_v2_tender_ids: str = ""
    requirement_extraction_llm_v2_blocked_tender_ids: str = ""
    requirement_extraction_llm_v2_max_sections: int = 6
    requirement_extraction_llm_v2_max_tokens: int = 1024
    rehearsal_summary_enabled: bool = False
    rehearsal_summary_publish_enabled: bool = False

    # --- Chunking ---
    chunk_min_size: int = 200
    chunk_max_size: int = 1500
    chunk_overlap: int = 100  # legacy (unused); semantic overlap is chunk_overlap_sentences
    chunk_overlap_sentences: int = 1

    # --- OnlyOffice ---
    onlyoffice_url: str = "http://localhost:8443"  # URL raggiungibile dal browser
    onlyoffice_jwt_secret: str = ""
    onlyoffice_internal_url: str = "http://onlyoffice"  # URL interno Docker
    backend_public_url: str = "http://tw-backend:8000"  # URL raggiungibile dal container OnlyOffice
    onlyoffice_file_token_ttl_seconds: int = 3600
    onlyoffice_ui_theme: str = "theme-dark"

    # --- KPI Reason Engine ---
    kpi_reason_engine_base_url: str = "http://tw-kpi-reason-engine:8010"
    kpi_reason_engine_service_token: str = ""
    kpi_reason_engine_timeout: float = 10.0

    # --- Ops Agent ---
    ops_agent_base_url: str = ""
    ops_agent_token: str = ""
    ops_agent_timeout: float = 5.0

    model_config = {"env_file": ".env", "env_file_encoding": "utf-8", "extra": "ignore"}

    @model_validator(mode="before")
    @classmethod
    def validate_secrets(cls, values: dict) -> dict:
        """Validate that sensitive settings are not using unsafe defaults."""
        sensitive_fields = {
            "app_secret_key": values.get("app_secret_key", ""),
            "admin_password": values.get("admin_password", ""),
            "database_url": values.get("database_url", ""),
            "neo4j_password": values.get("neo4j_password", ""),
            "minio_secret_key": values.get("minio_secret_key", ""),
            "onlyoffice_jwt_secret": values.get("onlyoffice_jwt_secret", ""),
        }

        errors = []
        for field_name, field_value in sensitive_fields.items():
            if not field_value or field_value.strip() == "":
                errors.append(f"{field_name} è obbligatorio e non può essere vuoto")
            elif any(unsafe in field_value.lower() for unsafe in UNSAFE_DEFAULTS):
                errors.append(f"{field_name} usa un valore non sicuro. Cambialo da '{field_value}'")

        if errors:
            raise ValueError("; ".join(errors))

        return values


# Singleton settings instance
settings = Settings()
