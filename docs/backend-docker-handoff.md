# 백엔드 도커 연동 지시서

> 12/4 Docker 개발 환경을 만들 때의 기록입니다(내용은 당시 그대로 둠). 현재 실행 방법은 [루트 README](../README.md) 1절을 봅니다.

**완료 조건** — 발표 노트북의 저장소 루트에서 `docker compose up --build -d`로 화면과 API가 올라오고, 정비 이력이 컨테이너 재생성 뒤에도 조회된다.

## 1. 저장소 루트에 통합 Compose 구성

- 루트에 `compose.yaml`을 추가한다. 기존 팀 Compose가 있다면 그 파일에 통합한다.
- `frontend`는 빌드 컨텍스트 `.`, Dockerfile `frontend/Dockerfile`, 포트 매핑 `127.0.0.1:5173:5173`을 사용한다. 빌드에 `가설검증/results/`의 JSON이 필요하다.
- `backend`는 Python 이미지에 `backend/requirements.txt`를 설치하고, `/workspace/backend`에서 아래 명령으로 실행한다. 백엔드 Dockerfile도 함께 제출한다.

```text
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

- 두 서비스는 같은 Compose 네트워크에 둔다. 브라우저의 `localhost:5173/api/…`는 Vite를 거쳐 `http://backend:8000/api/…`로 전달된다. 서비스 이름이나 내부 포트가 바뀌면 `API_PROXY_TARGET`을 맞춘다. 백엔드 포트의 호스트 공개는 프런트 연동에 필요하지 않다.
- 프런트의 `VITE_API_BASE_URL=/api`와 `VITE_SIMULATION_MODEL_ARTIFACT_URL=/api/rigs/HYD-01/model-feed`를 유지한다. `/api` 경로를 보존한다.
- 백엔드 헬스체크는 컨테이너 안의 `http://127.0.0.1:8000/api/health`를 호출한다. 프런트가 백엔드 준비 뒤 시작하도록 Compose에서 헬스체크 결과를 사용한다.

## 2. 데이터와 저장 경로

- `data/processed/hyd_cycles.csv`를 이미지의 `/workspace/data/processed/hyd_cycles.csv`에 포함하거나 같은 위치에 읽기 전용으로 마운트한다. 실제 경로는 `backend/app/config.py`의 저장소 루트 계산과 일치해야 한다.
- 참고 모델이 필요한 시연이면 `ml/models/uci-lda-health.json`도 같은 상대 경로에 제공한다. 이 파일은 참고 지표 용도이며 운전 판정은 피드의 `predicted`를 사용한다.
- SQLite 디렉터리 `/workspace/backend/data`에 이름 있는 볼륨을 연결하고 백엔드 프로세스의 쓰기 권한을 확인한다. 기존 PC의 DB를 이어 쓸 경우에는 볼륨으로 별도 이전하고 조회를 확인한다.

<!-- pagebreak -->

## 3. API 계약

- **상태** — `GET /api/health` → 200, `{"status":"ok"}`.
- **모델 피드** — `GET /api/rigs/HYD-01/model-feed` → 200. `rigId`, `version`, `scoreDirection`, `cycles`를 유지한다. UCI 피드는 `sourceCycle` 1~2205를 반환한다. CSV가 없거나 유효하지 않으면 503이다.
- **정비 기록** — `/api/maintenance-runs`에서 POST 201, 목록 GET 200을 확인한다. `/{id}` 상세 GET과 전체 갱신 PUT은 200, DELETE는 본문 없이 204다. 중복 생성은 409, 없는 ID의 상세·갱신은 404다.
- **응답 형식** — 목록은 요약 객체 배열, 상세는 저장한 전체 실행 객체에 `notes`를 붙인 형태다. 실행 상태·경보·복구를 복원할 수 있도록 전체 실행 JSON을 보존한다. 시간은 Unix 밀리초로 유지한다.
- **메모** — `POST /api/maintenance-runs/{id}/notes`는 201과 메모를 반환한다. 메모 표시를 인수 범위에 포함하면 서버의 `notes[].createdAt`과 화면의 `operatorNotes[].at` 변환을 프런트 담당자와 확인한다.

세부 요청과 응답 예시는 저장소의 `docs/api-interface.md`를 참고한다.

## 4. 인수 테스트와 전달물

1. 저장소 루트에서 `docker compose config --services`, `docker compose up --build -d`, `docker compose ps` 순으로 실행한다.
2. 프런트 주소를 통해 상태 API, 모델 피드, 정비 목록의 응답을 확인한다. 모델 피드는 2205개와 버전을 확인한다.
3. UI에서 테스트 운전을 시작·종료한 뒤, 목록과 상세에서 동일 실행 ID와 최종 상태를 확인한다. 서버 목록에서도 해당 ID가 보여야 한다.
4. 테스트 환경에서 `docker compose up -d --force-recreate backend`를 실행한다. 헬스체크가 정상으로 돌아온 뒤 기존 ID가 조회되는지 확인한다.
5. PM에게 Compose 파일과 빌드 파일이 포함된 버전, 접속 URL, 실행·종료 명령, 검증한 실행 ID와 API 응답 결과를 전달한다.
