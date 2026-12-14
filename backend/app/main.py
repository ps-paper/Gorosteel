"""FastAPI 진입점.

실행 (backend 폴더에서): uvicorn app.main:app --reload
API 문서: http://localhost:8000/docs
"""
import logging
import mimetypes
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

from app.config import CORS_ORIGINS, FRONTEND_DIST
from app.db import initialize_maintenance_db, maintenance_connection
from app.metrics import REGISTRY, MetricsMiddleware
from app.request_log import RequestLogMiddleware, configure_logging
from app.routers import components, cycles, diagnoses, maintenance, reports, rigs, scenarios
from app.services.cycle_store import FeatureImportError, import_d8_features
from app.services.handoff_info import handoff_summary, model_info
from app.services.model_feed import ModelFeedUnavailable, model_feed_gzip, model_version

configure_logging()  # NFR-10: LOG_LEVEL·LOG_FILE 환경 변수 (app/request_log.py)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """서버 시작 때 한 번: DB 표 준비 → D8 특징을 DB에 적재 → 모델 피드를 미리 만들어 둔다.

    특징·피드 준비가 실패해도 서버는 뜬다(경고만 남기고 /api/health에서 상태를 알린다).
    """
    initialize_maintenance_db()
    try:
        result = import_d8_features()
        logger.info("D8 features ready: %s rows, %s columns", result.row_count, result.feature_count)
    except FeatureImportError:
        logger.warning("D8 features unavailable; existing label feed remains active", exc_info=True)
    try:
        model_feed_gzip()  # 피드와 압축본을 시작할 때 만들어 첫 요청이 느리지 않게 한다
    except ModelFeedUnavailable:
        logger.warning("UCI model feed unavailable at startup", exc_info=True)
    yield


app = FastAPI(title="Gorosteel 유압 시스템 이상진단 API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)
# 모델 피드가 11.5 MB라 압축 없이는 화면의 5초 요청 제한 안에 못 받는 경우가 있다 (gzip 시 약 0.8 MB).
app.add_middleware(GZipMiddleware, minimum_size=1024)
# Prometheus 요청 수·응답 시간 (D18, app/metrics.py)
app.add_middleware(MetricsMiddleware)
# 요청·오류 로그와 X-Process-Time-Ms (NFR-10·NFR-01). 마지막에 추가해야 가장 바깥에서 압축까지 포함해 잰다.
app.add_middleware(RequestLogMiddleware)

app.include_router(components.router, prefix="/api")
app.include_router(cycles.router, prefix="/api")
app.include_router(diagnoses.router, prefix="/api")
app.include_router(maintenance.router, prefix="/api")
app.include_router(rigs.router, prefix="/api")
app.include_router(scenarios.router, prefix="/api")
app.include_router(reports.router, prefix="/api")


@app.get("/api/health")
def health():
    # 서버·DB·모델 결과 파일 상태와 인계 모델 일치 여부. Docker healthcheck와 Prometheus 경보가 이 응답을 쓴다.
    try:
        version = model_version()
    except ModelFeedUnavailable:
        version = None
    # FR-13: 서버·DB 연결·모델(결과 파일) 상태. DB를 못 쓰면 정비 기록 저장이 안 되므로 status를 degraded로 알린다.
    try:
        with maintenance_connection() as connection:
            connection.execute("SELECT 1").fetchone()
        database = "ok"
    except Exception:
        logger.warning("Maintenance DB health check failed", exc_info=True)
        database = "error"
    return {"status": "ok" if database == "ok" else "degraded", "database": database,
            "modelFeed": "ok" if version else "unavailable", "modelVersion": version, "handoff": handoff_summary(version)}


@app.get("/metrics", include_in_schema=False)
def metrics():
    """Prometheus가 읽어 가는 지표 (D18). 서비스·모델·최근 운전·드리프트. 설명은 app/metrics.py."""
    return Response(generate_latest(REGISTRY), media_type=CONTENT_TYPE_LATEST)


@app.get("/api/models")
def models():
    """FR-12: 모델 버전·학습일·평가 지표. 인계 manifest가 없으면 503."""
    try:
        version = model_version()
    except ModelFeedUnavailable:
        version = None
    info = model_info(version)
    if info is None:
        raise HTTPException(status_code=503, detail="모델 인계 정보(ml/models/handoff/manifest.json)를 읽지 못했습니다")
    return info


# 배포용 단일 컨테이너(deploy/Dockerfile)에서만 FRONTEND_DIST가 설정된다: 빌드된 화면을 API와 같은 주소로 제공.
# 개발 환경(compose, Vite 개발 서버)에는 영향 없음. 반드시 모든 /api 라우터 뒤에 둔다.
if FRONTEND_DIST is not None and (FRONTEND_DIST / "index.html").is_file():
    _dist = FRONTEND_DIST.resolve()

    @app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str, request: Request):
        # 실제 파일이 있으면 그 파일을, 없으면 index.html을 준다. _dist 밖 경로(../ 등)는 내보내지 않는다.
        if path == "api" or path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        file = (_dist / path).resolve()
        if path and file.is_file() and _dist in file.parents:
            # 빌드 산출물(assets/)은 브라우저가 1시간 재사용. 다시 받는 요청이 서버로 오지 않게 한다.
            headers = {"Cache-Control": "public, max-age=3600"} if path.startswith("assets/") else {}
            # 배포 이미지 빌드 때 미리 만든 .gz가 있으면 그대로 보낸다(deploy/Dockerfile).
            # 무료 서버 CPU(0.1개)로 요청마다 압축하면 60명 동시 접속 시 3D 모델(7.9 MB) 때문에 첫 화면이 약 5분 걸렸다(12/14 측정).
            gz = file.with_name(file.name + ".gz")
            if "gzip" in request.headers.get("accept-encoding", "") and gz.is_file():
                media_type = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
                headers.update({"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
                return FileResponse(gz, media_type=media_type, headers=headers)
            return FileResponse(file, headers=headers)
        return FileResponse(_dist / "index.html")  # 화면 내부 주소(새로고침 포함)는 index.html로
