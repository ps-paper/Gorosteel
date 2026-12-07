from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import JSONResponse

from app.config import PF_CURVES_FILE
from app.services.model_feed import RIG_ID, ModelFeedUnavailable, model_feed_json

router = APIRouter(prefix="/rigs", tags=["rigs"])


@router.get("/{rig_id}/model-feed", response_class=JSONResponse)
def get_model_feed(rig_id: str) -> Response:
    if rig_id != RIG_ID:
        raise HTTPException(status_code=404, detail="Rig not found")
    try:
        return Response(content=model_feed_json(), media_type="application/json")
    except ModelFeedUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@router.get("/{rig_id}/pf-curves", response_class=JSONResponse)
def get_pf_curves(rig_id: str) -> Response:
    """P-F 곡선 그래프 데이터 (ml/experiments/round2/rul/export_rul.py가 ml/models/pf-curves.json으로 내보냄)."""
    if rig_id != RIG_ID:
        raise HTTPException(status_code=404, detail="Rig not found")
    try:
        return Response(content=PF_CURVES_FILE.read_bytes(), media_type="application/json")
    except OSError as error:
        raise HTTPException(status_code=503, detail="P-F curves unavailable") from error
