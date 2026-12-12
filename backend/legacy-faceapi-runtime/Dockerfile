FROM node:22-slim

WORKDIR /opt/legacy-faceapi
ENV NODE_ENV=production
ENV LEGACY_FACEAPI_RUNTIME_ENABLED=false
ENV FACE_API_MODEL_ARTIFACTS_CLEARED=false
ENV LEGACY_FACEAPI_BIND_HOST=127.0.0.1
ENV LEGACY_FACEAPI_PORT=8766

RUN groupadd --system legacy \
    && useradd --system --gid legacy --home-dir /opt/legacy-faceapi --shell /usr/sbin/nologin legacy
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY model-assets.json ./
USER legacy
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD node src/server.mjs --healthcheck
CMD ["node", "src/server.mjs"]
