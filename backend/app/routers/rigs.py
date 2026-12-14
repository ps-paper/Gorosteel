"""설비(HYD-01) 단위 API: 화면이 쓰는 모델 피드와 P-F 곡선 데이터.

모델 피드는 2,205 사이클 × 4 부품의 판정·건강 지수·순위를 한 번에 보내는 배치 예측 결과다(D11·D16).
"""
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from app.config import PF_CURVES_FILE
from app.services.model_feed import RIG_ID, ModelFeedUnavailable, model_feed_gzip, model_feed_json

router = APIRouter(prefix="/rigs", tags=["rigs"])


@router.get("/{rig_id}/model-feed", response_class=JSONResponse)
def get_model_feed(rig_id: str, request: Request) -> Response:
    # 화면 판정의 원본. 결과 파일이 바뀌면 다음 요청부터 새 결과를 보낸다(model_feed.py 캐시 참고).
    if rig_id != RIG_ID:
        raise HTTPException(status_code=404, detail=f"설비 {rig_id}을(를) 찾을 수 없습니다 (HYD-01만 있습니다)")
    try:
        # 브라우저는 gzip을 받으므로 미리 압축해 둔 바이트를 그대로 보낸다 (GZipMiddleware는 Content-Encoding이 있으면 건너뜀).
        if "gzip" in request.headers.get("accept-encoding", "").lower():
            return Response(content=model_feed_gzip(), media_type="application/json",
                            headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
        return Response(content=model_feed_json(), media_type="application/json")
    except ModelFeedUnavailable as error:
        raise HTTPException(status_code=503, detail="모델 피드를 만들지 못했습니다 (data/processed·ml/models 파일 확인)") from error


@router.get("/{rig_id}/pf-curves", response_class=JSONResponse)
def get_pf_curves(rig_id: str) -> Response:
    """P-F 곡선 그래프 데이터 (ml/experiments/round2/rul/export_rul.py가 ml/models/pf-curves.json으로 내보냄)."""
    if rig_id != RIG_ID:
        raise HTTPException(status_code=404, detail=f"설비 {rig_id}을(를) 찾을 수 없습니다 (HYD-01만 있습니다)")
    try:
        return Response(content=PF_CURVES_FILE.read_bytes(), media_type="application/json")
    except OSError as error:
        raise HTTPException(status_code=503, detail="P-F 곡선 파일이 없습니다 (ml/models/pf-curves.json 확인)") from error
