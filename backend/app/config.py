"""경로와 공통 설정. 경로는 저장소 루트 기준으로 계산합니다."""
import os
from pathlib import Path

# backend/app/config.py에서 두 단계 위 = 저장소 루트. 어디서 서버를 띄워도 같은 경로를 쓴다.
ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data" / "processed"
MODEL_DIR = ROOT / "ml" / "models"

CYCLES_CSV = DATA_DIR / "hyd_cycles.csv"
CYCLES_V2_CSV = DATA_DIR / "hyd_cycles_v2.csv"
# 정비 실행·메모·진단 이력·리포트 이력을 담는 SQLite 파일 (db.py가 처음 실행 때 표를 만든다).
MAINTENANCE_DB = ROOT / "backend" / "data" / "gorosteel.db"

# 배포용 단일 컨테이너(deploy/Dockerfile)에서만 설정: 빌드된 화면 폴더. 없으면 API만 제공(개발 환경).
FRONTEND_DIST = Path(os.environ["FRONTEND_DIST"]) if os.environ.get("FRONTEND_DIST") else None

# 프론트엔드 개발 서버(Vite) 주소
CORS_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8443",
    "http://127.0.0.1:8443",
]

# 화면 판정(D11)·점검 순위(FR-04)·점검 권고(FR-05) 설정. 값은 요구사항 정의서 FR-04·TBD-01의 가정값이며 여기서 바꾼다.
# 위험 점수 = 중요도 × (0.6 × (1 − 건강 지수) + 0.4 × 위험 등급 확률). 중요도는 펌프 4 > 밸브 3 > 축압기 2 > 냉각기 1.
# 점검 권고: 위험으로 판정됐거나 위험 확률이 0.5 이상이면 점검을 권한다.
RISK_WEIGHTS = {"health": 0.6, "risk_probability": 0.4}
COMPONENT_IMPORTANCE = {"cooler": 1, "valve": 3, "pump": 4, "accumulator": 2}
INSPECTION_RISK_PROBABILITY = 0.5
PF_CURVES_FILE = MODEL_DIR / "pf-curves.json"

# 정기점검 주기(FR-27·29): 14일 = 14사이클 (1 Cycle = 1일, D13). 프론트 maintenanceConfig.inspectionInterval과 같아야 한다.
INSPECTION_INTERVAL_CYCLES = 14
