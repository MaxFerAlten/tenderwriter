# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim

ARG BUILD_CA_CERT_ENABLED=false

WORKDIR /app
COPY package.json package-lock.json ./

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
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

RUN --mount=type=secret,id=build-root-ca,target=/run/secrets/build-root-ca,required=false \
    if [ "$BUILD_CA_CERT_ENABLED" = "true" ]; then \
        if [ ! -s /run/secrets/build-root-ca ] || ! grep -q '^-----BEGIN CERTIFICATE-----' /run/secrets/build-root-ca; then \
            echo "BUILD_CA_CERT_FILE must contain a PEM certificate." >&2; \
            exit 1; \
        fi; \
        npm_config_strict_ssl=true npm_config_ignore_scripts=false NODE_EXTRA_CA_CERTS=/run/secrets/build-root-ca npm ci --omit=dev; \
    else \
        npm_config_strict_ssl=true npm_config_ignore_scripts=false npm ci --omit=dev; \
    fi

COPY server.mjs bridge-auth.mjs runtime-config.mjs copilot-errors.mjs session-lifecycle.mjs session-claim.mjs session-bridge.mjs ./

RUN useradd --uid 10001 --create-home --shell /usr/sbin/nologin copilot \
    && mkdir -p /copilot-data \
    && chown -R copilot:copilot /copilot-data

ENV HOME=/copilot-data \
    COPILOT_HOME=/copilot-data \
    COPILOT_CLI_PATH=/app/node_modules/@github/copilot/npm-loader.js \
    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt \
    PATH=/app/node_modules/.bin:/usr/local/bin:$PATH \
    PORT=8091

USER copilot
EXPOSE 8091

CMD ["node", "server.mjs"]
