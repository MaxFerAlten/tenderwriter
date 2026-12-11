# syntax=docker/dockerfile:1.7
FROM node:20-alpine AS build
ARG BUILD_CA_CERT_ENABLED=false

WORKDIR /app
COPY package*.json ./
RUN --mount=type=secret,id=build-root-ca,target=/run/secrets/build-root-ca,required=false \
    if [ "$BUILD_CA_CERT_ENABLED" = "true" ]; then \
        if [ ! -s /run/secrets/build-root-ca ] || ! grep -q '^-----BEGIN CERTIFICATE-----' /run/secrets/build-root-ca; then \
            echo "BUILD_CA_CERT_FILE must contain a PEM certificate." >&2; \
            exit 1; \
        fi; \
        npm config set strict-ssl true && \
        NODE_EXTRA_CA_CERTS=/run/secrets/build-root-ca npm install --include=dev && \
        NODE_EXTRA_CA_CERTS=/run/secrets/build-root-ca npm install -g typescript; \
    else \
        npm config set strict-ssl true && \
        npm install --include=dev && \
        npm install -g typescript; \
    fi
COPY . .
ARG VITE_AUTH_MODE=legacy
ARG VITE_KC_URL=http://localhost:8180
ARG VITE_KC_REALM=tenderwriter
ARG VITE_KC_CLIENT_ID=tw-frontend
ENV VITE_AUTH_MODE=$VITE_AUTH_MODE
ENV VITE_KC_URL=$VITE_KC_URL
ENV VITE_KC_REALM=$VITE_KC_REALM
ENV VITE_KC_CLIENT_ID=$VITE_KC_CLIENT_ID
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
ENV MM_LOGIN_REDIRECT_MODE=off
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
EXPOSE 3000
CMD ["/bin/sh", "-c", "envsubst '$$MM_LOGIN_REDIRECT_MODE' < /etc/nginx/templates/default.conf.template > /etc/nginx/conf.d/default.conf && exec nginx -g 'daemon off;'"]
