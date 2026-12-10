#!/bin/sh
# 12/9 인계 모델을 백엔드 Docker와 같은 환경(python:3.10-slim + backend/requirements.txt)에서 만든다.
# 모델 파일은 만든 환경의 scikit-learn·numpy 버전으로만 안전하게 불러올 수 있기 때문이다.
# 저장소 루트에서 실행 (data/raw 원본 필요):
#   docker run --rm -v "$PWD:/repo:ro" -v "$PWD/ml/models/handoff:/out" python:3.10-slim sh /repo/ml/pipeline/handoff_docker.sh
#   (Git Bash에서는 앞에 MSYS_NO_PATHCONV=1)
set -e
pip install --quiet --no-cache-dir -r /repo/backend/requirements.txt scipy
mkdir -p /work/data /work/ml/experiments
cp -r /repo/ml/pipeline /work/ml/ && touch /work/ml/__init__.py
cp -r /repo/ml/experiments/soa /work/ml/experiments/ && rm -rf /work/ml/experiments/soa/cache
cp -r /repo/ml/models /work/ml/models && rm -rf /work/ml/models/handoff
cp -r /repo/data/processed /work/data/processed && ln -s /repo/data/raw /work/data/raw
cd /work
python -m ml.pipeline.handoff
cp -r /work/ml/models/handoff/. /out/
