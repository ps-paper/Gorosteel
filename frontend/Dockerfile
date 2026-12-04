FROM node:22-bookworm-slim

WORKDIR /workspace/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
COPY ["가설검증/results/", "/workspace/가설검증/results/"]

ENV PORT=5173 \
    FIGMA_DEV_SERVER_HOST=0.0.0.0 \
    API_PROXY_TARGET=http://backend:8000 \
    VITE_API_BASE_URL=/api \
    VITE_SIMULATION_MODEL_ARTIFACT_URL=/api/rigs/HYD-01/model-feed

EXPOSE 5173
CMD ["npm", "run", "dev"]
