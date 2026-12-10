# 고로쇠 재학습 파이프라인 (D9): Airflow standalone (웹 UI + 스케줄러 + SQLite) 한 컨테이너
FROM apache/airflow:2.10.5-python3.12
COPY ml/pipeline/requirements-airflow.txt /tmp/requirements-airflow.txt
RUN pip install --no-cache-dir -r /tmp/requirements-airflow.txt
ENV AIRFLOW__CORE__LOAD_EXAMPLES=False \
    AIRFLOW__CORE__DAGS_FOLDER=/workspace/ml/pipeline/dags \
    PYTHONPATH=/workspace \
    PYTHONIOENCODING=utf-8 \
    MPLBACKEND=Agg
WORKDIR /workspace
CMD ["airflow", "standalone"]
