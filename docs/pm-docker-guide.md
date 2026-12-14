# 프로젝트 매니저용 도커 실행 안내

> 12/4 Docker 개발 환경을 만들 때의 기록입니다(내용은 당시 그대로 둠). 현재 실행 방법은 [루트 README](../README.md) 1절을 봅니다.

Windows 발표 노트북에서 Gorosteel 대시보드를 열고, 정비 실행이 서버에 저장되는지 확인하는 안내입니다.

## 1. 실행 전 준비

- 백엔드 담당자에게 발표용 저장소 사본과 루트의 `compose.yaml` 또는 `docker-compose.yml`을 받으세요. 현재 작업본에는 프런트용 Dockerfile이 있으며 통합 Compose 파일은 백엔드 담당자의 전달 항목입니다.
- Docker Desktop을 열고 엔진이 실행될 때까지 기다리세요.
- 파일 탐색기에서 Compose 파일이 있는 저장소 루트를 열고, 주소창에 `powershell`을 입력해 명령 창을 여세요. 이 PC의 저장소 루트는 `C:\Gorosteel`입니다.

## 2. 대시보드 켜기

아래 명령을 한 줄씩 실행하세요. 첫 실행은 이미지와 의존성을 내려받아 시간이 걸릴 수 있습니다.

```powershell
docker compose config --services
docker compose up --build -d
docker compose ps
```

첫 명령 결과에 `frontend`와 `backend`가 있어야 합니다. 마지막 명령에서 두 서비스가 `Up`인지 확인하고, 백엔드에 `health: starting`이 표시되면 잠시 후 다시 확인하세요. 크롬이나 엣지에서 **http://localhost:5173/** 을 여세요.

## 3. 발표 전 확인

1. **화면** — 대시보드에서 냉각기, 밸브, 펌프, 축압기가 표시되는지 확인합니다.
2. **서버 연결** — http://localhost:5173/api/health 에서 `{"status":"ok"}`가 보이는지 확인합니다.
3. **모델 피드** — 운전 시작 전에 http://localhost:5173/api/rigs/HYD-01/model-feed 가 JSON을 반환하는지 확인합니다. `uci-label-v0`는 UCI 실험 라벨을 뜻합니다.
4. **서버 저장** — 시뮬레이션에서 운전을 시작하고 종료한 뒤 기록을 다시 엽니다. http://localhost:5173/api/maintenance-runs 에도 방금 만든 실행이 보이면 서버에 저장된 것입니다. 화면 기록은 브라우저 저장으로도 보일 수 있습니다.

<!-- pagebreak -->

## 문제가 생겼을 때

- **Compose 파일을 찾지 못함** — PowerShell을 연 폴더와 백엔드 담당자가 전달한 Compose 파일을 확인하세요.
- **Docker 엔진 연결 오류** — Docker Desktop이 열려 있고 엔진이 실행 중인지 확인한 뒤 다시 실행하세요.
- **5173 포트 사용 중** — 기존 실행을 `docker compose ps`로 확인하세요. 다른 프로그램이 포트를 쓰고 있다면 담당자에게 외부 포트와 접속 주소를 확인하세요.
- **화면은 열리는데 상태 확인이 실패함** — 아래 명령 결과와 오류가 난 주소를 백엔드 담당자에게 전달하세요.
- **상태 확인만 성공하고 모델 피드가 503임** — 담당자에게 컨테이너의 UCI 데이터 파일을 확인해 달라고 전달하세요.

```powershell
docker compose ps
docker compose logs --tail 80 frontend backend
```

## 발표 후 종료

```powershell
docker compose stop
```

같은 구성으로 다시 켤 때는 `docker compose up -d`를 실행하세요. 담당자에게 새 소스나 설정을 받은 경우에는 `docker compose up --build -d`로 다시 시작하세요. 저장 이력이 필요한 발표 환경에서는 볼륨 삭제 옵션을 사용하지 마세요.

## 기존 검증 기록

첨부 안내서에는 커밋 `c15d0de`의 테스트용 Compose에서 화면, 모델 피드, 정비 기록 생성·갱신·조회와 SQLite 저장을 확인했다고 기록되어 있습니다. 발표에 사용할 팀 Compose에서도 위의 발표 전 확인을 수행하세요.
