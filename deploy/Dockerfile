# 배포용 단일 컨테이너: 빌드된 화면 + API를 한 주소로 제공 (외부 확인용, 예: Render).
# 개발 환경은 그대로 compose.yaml(Vite 개발 서버 + backend)을 쓴다.
# 로컬 시험: docker build -f deploy/Dockerfile -t gorosteel-web .  →  docker run --rm -p 127.0.0.1:18000:8000 gorosteel-web
#            → http://localhost:18000/

# 1단계: 화면 빌드
FROM node:22-bookworm-slim AS frontend
WORKDIR /workspace/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
COPY ["가설검증/results/", "/workspace/가설검증/results/"]
ENV VITE_API_BASE_URL=/api \
    VITE_SIMULATION_MODEL_ARTIFACT_URL=/api/rigs/HYD-01/model-feed
RUN npm run build
# 큰 정적 파일은 미리 gzip해 둔다(원본도 유지). 서버가 요청마다 압축하지 않고 .gz를 그대로 보낸다(backend/app/main.py).
RUN find dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.glb' -o -name '*.hdr' -o -name '*.svg' -o -name '*.json' \) \
      -size +1k -exec gzip -9 -k {} +

# 2단계: API + 화면 파일
FROM python:3.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FRONTEND_DIST=/workspace/frontend/dist
WORKDIR /workspace/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY data/processed /workspace/data/processed
COPY ml/models /workspace/ml/models
COPY --from=frontend /workspace/frontend/dist /workspace/frontend/dist
# 정비 기록 SQLite. 배포 서비스 무료 플랜은 디스크가 없어 재시작·재배포 시 초기화된다(시연에는 문제 없음).
RUN mkdir -p /workspace/backend/data

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD python -c "import os,urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT', '8000'), timeout=3).status == 200 else 1)"
# 배포 서비스가 PORT를 정해 주면 그 포트, 아니면 8000
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
