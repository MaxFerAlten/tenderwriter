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
ENV HF_HOME=/opt/huggingface

# System dependencies for WeasyPrint and unstructured
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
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

# Preinstall PyTorch for the chosen flavor so sentence-transformers does not
# pull CUDA wheels. The dedicated ingestion worker overrides these CPU defaults.
RUN pip install --no-cache-dir \
    --index-url ${TORCH_INDEX_URL} \
    --extra-index-url https://pypi.org/simple \
    torch==${TORCH_VERSION}+${TORCH_FLAVOR} \
    torchvision==${TORCHVISION_VERSION}+${TORCH_FLAVOR}

# Install Python dependencies. The constraint file stops the resolver from
# replacing the preinstalled torch flavor with the default CUDA wheels.
COPY pyproject.toml .
RUN printf 'torch==%s\ntorchvision==%s\n' "${TORCH_VERSION}" "${TORCHVISION_VERSION}" \
        > /tmp/torch-constraints.txt \
    && PIP_CONSTRAINT=/tmp/torch-constraints.txt pip install --no-cache-dir \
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
