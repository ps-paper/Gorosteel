"""Airflow 없이 재학습 파이프라인 한 번 실행: python -m ml.pipeline --blocks 5 [--corrupt labels|sensor]"""
import argparse
import json

from ml.pipeline.steps import STEPS, new_run

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--blocks", type=int, default=5, help="도착한 블록 수 1..5 (441 사이클씩)")
parser.add_argument("--corrupt", choices=["labels", "sensor"], help="게이트 실패 시험용 데이터 오류")
parser.add_argument("--backend", help="배포 후 확인할 백엔드 주소 (예: http://localhost:8000)")
args = parser.parse_args()

run_dir = new_run(args.blocks, args.corrupt)
print("run:", run_dir)
for step in STEPS:
    result = step(run_dir, args.backend) if step.__name__ == "check_backend" else step(run_dir)
    print(f"[{step.__name__}]", json.dumps(result, ensure_ascii=False))
