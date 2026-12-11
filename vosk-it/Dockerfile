# syntax=docker/dockerfile:1.7
FROM alphacep/kaldi-vosk-server:latest

ENV MODEL_VERSION 0.22
ARG BUILD_CA_CERT_ENABLED=false

RUN --mount=type=secret,id=build-root-ca,target=/run/secrets/build-root-ca,required=false \
    if [ "$BUILD_CA_CERT_ENABLED" = "true" ]; then \
        if [ ! -s /run/secrets/build-root-ca ] || ! grep -q '^-----BEGIN CERTIFICATE-----' /run/secrets/build-root-ca; then \
            echo "BUILD_CA_CERT_FILE must contain a PEM certificate." >&2; \
            exit 1; \
        fi; \
        install -m 0644 /run/secrets/build-root-ca /usr/local/share/ca-certificates/build-root-ca.crt && \
        update-ca-certificates; \
    fi

RUN mkdir /opt/vosk-model-it \
    && cd /opt/vosk-model-it \
    && wget -q https://alphacephei.com/vosk/models/vosk-model-it-${MODEL_VERSION}.zip \
    && unzip vosk-model-it-${MODEL_VERSION}.zip \
    && mv vosk-model-it-${MODEL_VERSION} model \
    && rm vosk-model-it-${MODEL_VERSION}.zip

EXPOSE 2700

WORKDIR /opt/vosk-server/websocket

CMD [ "python3", "./asr_server.py", "/opt/vosk-model-it/model" ]
