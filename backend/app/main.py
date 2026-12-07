"""FastAPI 진입점.

실행 (backend 폴더에서): uvicorn app.main:app --reload
API 문서: http://localhost:8000/docs
"""
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import CORS_ORIGINS
from app.db import initialize_maintenance_db
from app.routers import components, cycles, diagnoses, maintenance, rigs
from app.services.cycle_store import FeatureImportError, import_d8_features
from app.services.model_feed import ModelFeedUnavailable, model_feed_json, model_version

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    initialize_maintenance_db()
    try:
        result = import_d8_features()
        logger.info("D8 features ready: %s rows, %s columns", result.row_count, result.feature_count)
    except FeatureImportError:
        logger.warning("D8 features unavailable; existing label feed remains active", exc_info=True)
    try:
        model_feed_json()
    except ModelFeedUnavailable:
        logger.warning("UCI model feed unavailable at startup", exc_info=True)
    yield


app = FastAPI(title="Gorosteel 유압 시스템 이상진단 API", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(components.router, prefix="/api")
app.include_router(cycles.router, prefix="/api")
app.include_router(diagnoses.router, prefix="/api")
app.include_router(maintenance.router, prefix="/api")
app.include_router(rigs.router, prefix="/api")


@app.get("/api/health")
def health():
    try:
        version = model_version()
    except ModelFeedUnavailable:
        version = None
    return {"status": "ok", "modelVersion": version}
