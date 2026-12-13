"""학습된 모델 불러오기.

ml/ 쪽에서 부품별 모델을 ml/models/{key}.joblib 로 저장하면 여기서 읽습니다.
"""
# 참고: 지금 서버는 모델을 직접 부르지 않고 결과 파일(uci-lda-health.json)만 읽는다(배치 예측, 12/8 결정).
# 이 모듈은 실시간 예측을 붙일 때를 위해 남겨 둔 것으로, 현재 어느 API에서도 호출하지 않는다.
import joblib

from app.config import MODEL_DIR


def load_model(key: str):
    """부품 key(cooler, valve, pump, accumulator)의 모델. 아직 없으면 None."""
    path = MODEL_DIR / f"{key}.joblib"
    return joblib.load(path) if path.exists() else None
