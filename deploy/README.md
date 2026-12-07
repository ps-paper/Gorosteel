# 외부 확인용 배포 (Render)

교수님 등 팀 밖에서 설치 없이 URL로 화면을 볼 수 있게, 화면(빌드 결과)과 API를 컨테이너 하나로 묶어 배포합니다.
개발은 지금처럼 `docker compose up --build -d`(Vite 개발 서버 + backend)를 씁니다.

| 파일 | 역할 |
|---|---|
| `deploy/Dockerfile` | 1단계 화면 빌드(`npm run build`), 2단계 FastAPI가 API와 화면 파일을 같은 주소로 제공 |
| `deploy/Dockerfile.dockerignore` | 필요한 폴더만 빌드에 넣음 |
| `render.yaml` | Render 설정: 무료 플랜, 싱가포르, `develop` 자동 배포, 상태 확인 `/api/health` |

백엔드는 `FRONTEND_DIST`가 설정된 경우(배포 컨테이너)에만 화면 파일을 제공합니다. 개발 환경에는 영향이 없습니다.
모델 피드(11.5 MB)는 gzip으로 약 0.8 MB로 줄여 보냅니다. 화면의 API 요청 제한이 5초라 압축이 없으면 느린 회선에서 실패합니다.

## 로컬에서 미리 보기

```bash
docker build -f deploy/Dockerfile -t gorosteel-web .
docker run --rm -p 127.0.0.1:18000:8000 gorosteel-web   # → http://localhost:18000/
```

## Render 처음 설정 (한 번만)

1. https://render.com 가입 (GitHub 계정으로 로그인)
2. New → Blueprint → 저장소 `ps-paper/Gorosteel` 연결 → `render.yaml` 확인 → Apply
3. 빌드가 끝나면 `https://gorosteel….onrender.com` 주소가 나옴. 이후 `develop`에 병합할 때마다 자동 재배포

## 알아 둘 것

- 무료 플랜은 15분 동안 접속이 없으면 잠듭니다. 다음 첫 접속은 깨어나는 데 1분 안팎 걸립니다.
- 디스크가 없어 정비 기록(SQLite)은 재시작·재배포 때 초기화됩니다.
- 로그인이 없어 주소를 아는 사람은 누구나 볼 수 있습니다(데이터는 공개 UCI 데이터).
- 화면은 "운전 대기"로 시작합니다. 오른쪽 위 **운전 제어**를 눌러 가상 운전을 시작합니다.
