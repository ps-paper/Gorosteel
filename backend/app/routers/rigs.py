from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import JSONResponse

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
