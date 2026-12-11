# syntax=docker/dockerfile:1.7
FROM python:3.11-slim

WORKDIR /app

ARG TORCH_VERSION=2.12.0
ARG TORCHVISION_VERSION=0.27.0
ARG TORCH_CPU_INDEX_URL=https://download.pytorch.org/whl/cpu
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
    libglib2.0-0 \
    poppler-utils \
    tesseract-ocr \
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

# Pin CPU-only PyTorch and torchvision so dependency resolution cannot replace them
# with the much larger CUDA-enabled wheels from PyPI.
RUN printf 'torch==%s+cpu\ntorchvision==%s+cpu\n' "$TORCH_VERSION" "$TORCHVISION_VERSION" > /tmp/torch-constraints.txt && \
    pip install --no-cache-dir \
    --index-url ${TORCH_CPU_INDEX_URL} \
    --extra-index-url https://pypi.org/simple \
    --cert /etc/ssl/certs/ca-certificates.crt \
    torch==${TORCH_VERSION}+cpu \
    torchvision==${TORCHVISION_VERSION}+cpu

# Install Python dependencies
COPY pyproject.toml .
RUN pip install --no-cache-dir \
    --constraint /tmp/torch-constraints.txt \
    --cert /etc/ssl/certs/ca-certificates.crt \
    -e .

# Copy application code
COPY . .

EXPOSE 8000

CMD ["sh", "-c", "if [ \"$APP_DEBUG\" = \"true\" ]; then exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --log-level debug; else exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --log-level info; fi"]
