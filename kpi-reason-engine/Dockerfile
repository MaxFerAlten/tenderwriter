# syntax=docker/dockerfile:1.7
FROM python:3.11-slim

ARG BUILD_CA_CERT_ENABLED=false
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

RUN --mount=type=secret,id=build-root-ca,target=/run/secrets/build-root-ca,required=false \
    if [ "$BUILD_CA_CERT_ENABLED" = "true" ]; then \
        if [ ! -s /run/secrets/build-root-ca ] || ! grep -q '^-----BEGIN CERTIFICATE-----' /run/secrets/build-root-ca; then \
            echo "BUILD_CA_CERT_FILE must contain a PEM certificate." >&2; \
            exit 1; \
        fi; \
        install -m 0644 /run/secrets/build-root-ca /usr/local/share/ca-certificates/build-root-ca.crt && \
        update-ca-certificates; \
    fi

COPY pyproject.toml ./
RUN pip install --no-cache-dir --cert /etc/ssl/certs/ca-certificates.crt -e .

COPY . .

EXPOSE 8010

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8010", "--log-level", "info"]
