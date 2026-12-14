"""12/9 모델 인계물(D16) 요약 — /api/health에 싣는다.

모델 연결 방식 (WBS 4.2.4, 12/8 확정): 배치 예측 구조.
- 모델 파일(ml/models/handoff/*.joblib, manifest.json)로 예측하는 일은 파이프라인(ml/pipeline, Airflow DAG)이 한다.
- 파이프라인이 만든 결과 파일(ml/models/uci-lda-health.json)을 백엔드가 읽고, 파일이 바뀌면 다음 요청부터 새 결과를 쓴다.
- 그래서 백엔드는 모델 파일을 직접 열지 않는다. 여기서는 manifest만 읽어 어떤 인계물이 배포됐는지,
  화면 피드 버전과 같은 모델인지 보여 준다.
"""
import hashlib
import json
import logging
from functools import lru_cache
from pathlib import Path

from app.config import MODEL_DIR

HANDOFF_MANIFEST = MODEL_DIR / "handoff" / "manifest.json"
logger = logging.getLogger(__name__)


def _signature(path: Path):
    """manifest 파일의 (경로, 수정 시각, 크기). _summary 캐시 키."""
    try:
        stat = path.stat()
    except OSError:
        return None
    return (str(path), stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=4)
def _summary(signature) -> dict | None:
    """manifest에서 버전·생성 시각·모델 수·입력 열 수·해시 앞 12자리만 뽑는다. 못 읽으면 None."""
    if signature is None:
        return None
    path = Path(signature[0])
    try:
        raw = path.read_bytes()
        manifest = json.loads(raw)
        evaluation = manifest.get("evaluation") or {}
        return {
            "version": evaluation.get("modelVersion"),
            "createdAt": manifest.get("createdAt"),
            "models": len(manifest.get("files") or {}),
            "inputColumns": len(manifest.get("inputColumns") or []),
            # Windows 체크아웃(core.autocrlf)은 줄바꿈을 CRLF로 바꾸므로 LF 기준으로 해시해 배포판(Linux)과 같은 값을 낸다.
            "manifestSha256": hashlib.sha256(raw.replace(b"\r\n", b"\n")).hexdigest()[:12],
        }
    except (OSError, ValueError, AttributeError):
        logger.warning("Could not read model handoff manifest at %s", path, exc_info=True)
        return None


def handoff_summary(feed_version: str | None, path: Path = HANDOFF_MANIFEST) -> dict | None:
    """인계물 manifest 요약. matchesFeed = 화면 피드(결과 파일) 버전과 인계 모델 버전이 같은지."""
    summary = _summary(_signature(path))
    if summary is None:
        return None
    return {**summary, "matchesFeed": summary["version"] is not None and summary["version"] == feed_version}


def model_info(feed_version: str | None, path: Path = HANDOFF_MANIFEST) -> dict | None:
    """FR-12: 배포된 모델 8개의 버전·학습일·평가 지표(시간 블록 5-fold macro F1)와 부품별 모델 종류."""
    try:
        manifest = json.loads(path.read_bytes())
    except (OSError, ValueError):
        logger.warning("Could not read model handoff manifest at %s", path, exc_info=True)
        return None
    evaluation = manifest.get("evaluation") or {}
    components = {
        part: {kind: {key: spec.get(key) for key in ("file", "model", "output")} for kind, spec in models.items() if isinstance(spec, dict)}
        for part, models in (manifest.get("components") or {}).items() if isinstance(models, dict)}
    version = evaluation.get("modelVersion")
    return {"version": version, "createdAt": manifest.get("createdAt"), "trainingData": manifest.get("trainingData"),
            "timeAssumption": manifest.get("timeAssumption"), "inputColumns": len(manifest.get("inputColumns") or []),
            "evaluation": {"method": evaluation.get("official"), "blockCvMacroF1": evaluation.get("blockCvF1")},
            "components": components, "feedVersion": feed_version, "matchesFeed": version is not None and version == feed_version}
