"""고로쇠 재학습 DAG (결정 D9).

수동 실행(Trigger DAG w/ config): {"blocks": 2..5, "corrupt": null | "labels" | "sensor"}
  수집 → 품질 점검 → 학습·평가(이전 블록 학습, 새 블록 평가) → 게이트 → 결과 파일 생성 → 배포 → 백엔드 확인
게이트를 통과하고 5개 블록이 모두 모였을 때만 ml/models의 화면용 결과 파일을 교체한다.
단계 구현은 ml/pipeline/steps.py에 있고, Airflow 없이 python -m ml.pipeline 으로도 같은 순서로 돈다.
"""
from __future__ import annotations

import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

try:  # Airflow 3
    from airflow.sdk import Param, dag, task
except ImportError:  # Airflow 2.x
    from airflow.decorators import dag, task
    from airflow.models.param import Param


@dag(
    dag_id="gorosteel_retrain",
    description="UCI 블록 도착 시뮬레이션: 재학습 → 블록 평가 → 게이트 → 결과 파일 배포",
    schedule=None,
    start_date=datetime(2026, 12, 1),
    catchup=False,
    tags=["gorosteel", "D9"],
    params={
        "blocks": Param(5, type="integer", minimum=1, maximum=5, description="도착한 블록 수 (441 사이클씩)"),
        "corrupt": Param(None, type=["null", "string"], enum=[None, "labels", "sensor"],
                         description="게이트 실패 시험용 데이터 오류"),
    },
)
def gorosteel_retrain():
    # 단계 순서: 시작 → 도착(ingest) → 품질 점검 → 학습·평가 → 게이트 → 결과 파일 → 배포 → 서버 확인.
    # 각 단계는 ml/pipeline/steps.py의 같은 이름 함수를 부르고, 실행 폴더 경로를 다음 단계로 넘긴다.
    @task
    def start(**context) -> str:
        from ml.pipeline.steps import new_run

        params = context["params"]
        return str(new_run(int(params["blocks"]), params.get("corrupt"), run_id=context["run_id"].replace(":", "-")))

    def step(name: str):
        # steps.py의 함수 이름으로 Airflow 작업을 만든다. 품질 점검이 실패해도 이후 단계는 돌되, 게이트가 배포를 막는다.
        @task(task_id=name)
        def run(run_dir: str) -> str:
            from ml.pipeline import steps

            result = getattr(steps, name)(Path(run_dir))
            print(result)
            if name == "quality" and not result["passed"]:
                print("품질 점검 실패 · 이후 단계는 배포하지 않고 기록만 남깁니다.")
            return run_dir

        return run

    run_dir = start()
    for name in ("ingest", "quality", "train_evaluate", "gate", "export", "deploy", "check_backend"):
        run_dir = step(name)(run_dir)


gorosteel_retrain()
