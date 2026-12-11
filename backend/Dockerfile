# syntax=docker/dockerfile:1.7
FROM python:3.11-slim

WORKDIR /app

ARG TORCH_VERSION=2.12.0
ARG TORCHVISION_VERSION=0.27.0
# rocm7.1 wheels segfault on gfx1151 (Strix Halo) queue creation; 7.2 has the fix.
# See https://github.com/pytorch/pytorch/issues/173367
ARG TORCH_FLAVOR=cpu
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
ARG EMBEDDING_MODEL=BAAI/bge-base-en-v1.5
ARG SPACY_MODEL=it_core_news_sm
ARG PRELOAD_INGESTION_MODELS=false
ARG BUILD_CA_CERT_ENABLED=false

ENV REQUESTS_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    CURL_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    HF_HOME=/opt/huggingface \
    HF_HUB_CACHE=/opt/huggingface/hub \
    HF_HUB_OFFLINE=0

# System dependencies for WeasyPrint and unstructured
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libgdk-pixbuf-2.0-0 \
    libffi-dev \
    libcairo2 \
    libgl1 \
    libglib2.0-0 \
    poppler-utils \
    tesseract-ocr \
    tesseract-ocr-ita \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Trust an optional host-provided root CA without baking it into build arguments or logs.
RUN --mount=type=secret,id=build-root-ca,target=/run/secrets/build-root-ca,required=false \
    if [ "$BUILD_CA_CERT_ENABLED" = "true" ]; then \
        if [ ! -s /run/secrets/build-root-ca ] || ! grep -q '^-----BEGIN CERTIFICATE-----' /run/secrets/build-root-ca; then \
            echo "BUILD_CA_CERT_FILE must contain a PEM certificate." >&2; \
            exit 1; \
        fi; \
        install -m 0644 /run/secrets/build-root-ca /usr/local/share/ca-certificates/build-root-ca.crt && \
        update-ca-certificates; \
    fi

# Preinstall PyTorch for the chosen flavor so sentence-transformers does not
# pull CUDA wheels. The dedicated ingestion worker overrides these CPU defaults.
RUN printf 'torch==%s+%s\ntorchvision==%s+%s\n' \
        "${TORCH_VERSION}" "${TORCH_FLAVOR}" \
        "${TORCHVISION_VERSION}" "${TORCH_FLAVOR}" \
        > /tmp/torch-constraints.txt \
    && pip install --no-cache-dir \
    --cert /etc/ssl/certs/ca-certificates.crt \
    --index-url ${TORCH_INDEX_URL} \
    --extra-index-url https://pypi.org/simple \
    torch==${TORCH_VERSION}+${TORCH_FLAVOR} \
    torchvision==${TORCHVISION_VERSION}+${TORCH_FLAVOR}

# Install Python dependencies. The constraint file stops the resolver from
# replacing the preinstalled torch flavor with the default CUDA wheels.
COPY pyproject.toml .
RUN PIP_CONSTRAINT=/tmp/torch-constraints.txt pip install --no-cache-dir \
        --cert /etc/ssl/certs/ca-certificates.crt \
        --extra-index-url ${TORCH_INDEX_URL} -e .

# Cache models only in the GPU ingestion image so other services stay smaller.
RUN if [ "${PRELOAD_INGESTION_MODELS}" = "true" ]; then \
        python -c "from sentence_transformers import SentenceTransformer; \
SentenceTransformer('${EMBEDDING_MODEL}', device='cpu')" \
        && python -c "from unstructured_inference.models.base import get_model; get_model()" \
        && python -c "from unstructured_inference.models.tables import \
DEFAULT_MODEL, UnstructuredTableTransformerModel; \
UnstructuredTableTransformerModel().initialize(DEFAULT_MODEL, device='cpu')" \
        && python -m spacy download "${SPACY_MODEL}"; \
    fi

# Copy application code
COPY . .

EXPOSE 8000

CMD ["sh", "-c", "if [ \"$APP_DEBUG\" = \"true\" ]; then exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --log-level debug; else exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --log-level info; fi"]
