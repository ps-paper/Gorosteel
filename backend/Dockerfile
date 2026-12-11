# 백엔드(FastAPI) 개발용 이미지. 빌드 컨텍스트는 저장소 루트입니다 (compose.yaml).
# app/config.py가 저장소 루트를 parents[2]로 계산하므로 /workspace/backend/app 구조를 유지합니다.
FROM python:3.10-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /workspace/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
# SQLite 파일 위치. compose.yaml에서 이름 있는 볼륨을 연결해 재시작 후에도 보존합니다.
RUN mkdir -p /workspace/backend/data /workspace/data/processed /workspace/ml/models

EXPOSE 8000
# 12/10 안정화: 시작 직후 결과 파일(수십 MB)을 읽는 동안 상태 점검이 늦을 수 있어 start-period 20s → 60s (배포판 deploy/Dockerfile과 같게)
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --retries=5 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2).status == 200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
