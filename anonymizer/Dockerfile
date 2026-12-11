# syntax=docker/dockerfile:1.7
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1
ARG BUILD_CA_CERT_ENABLED=false
WORKDIR /app

COPY requirements.txt .
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential gcc ca-certificates \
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

ENV PIP_CERT=/etc/ssl/certs/ca-certificates.crt \
    REQUESTS_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt

RUN pip install --no-cache-dir -r requirements.txt \
    && python -m spacy download it_core_news_lg \
    && apt-get purge -y build-essential gcc \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

COPY . /app

CMD ["python", "-m", "run"]
