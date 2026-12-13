"""요청·오류 로그 (NFR-10, 시스템 운영 가이드 WBS 6.2).

모든 /api 요청을 한 줄로 남긴다: 시각, 메서드, 경로(사이클·단계 같은 쿼리 포함), 상태 코드, 처리 시간.
  2026-12-12 10:00:00,123 INFO app.request GET /api/scenarios/pump-01/rul?step=40 -> 200 (12.3 ms)
- 4xx는 WARNING, 5xx와 처리 중 예외는 ERROR(예외는 스택까지)로 남긴다.
- 응답 헤더 X-Process-Time-Ms에 응답 헤더를 보내기까지 걸린 시간을 넣는다 (NFR-01 측정용).
- 화면 파일(배포판의 /assets 등)은 남기지 않는다.

설정 (환경 변수):
  LOG_LEVEL  기본 INFO. DEBUG·WARNING·ERROR 가능
  LOG_FILE   지정하면 그 파일에도 남긴다. 5 MB마다 새 파일, 이전 파일 3개까지 보관 (gorosteel.log.1~3)
"""
import logging
import os
import time
from logging.handlers import RotatingFileHandler

REQUEST_LOGGER = logging.getLogger("app.request")
LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"
_HANDLER_MARK = "_gorosteel_handler"


def configure_logging(level: str | None = None, log_file: str | None = None) -> logging.Logger:
    """app.* 로거(백엔드 전체)에 출력 형식·수준·파일 저장을 설정한다. 여러 번 불러도 처리기는 한 번만 붙는다."""
    logger = logging.getLogger("app")
    logger.setLevel((level or os.environ.get("LOG_LEVEL") or "INFO").upper())
    for handler in [h for h in logger.handlers if getattr(h, _HANDLER_MARK, False)]:
        logger.removeHandler(handler)
        handler.close()

    formatter = logging.Formatter(LOG_FORMAT)
    handlers: list[logging.Handler] = [logging.StreamHandler()]
    path = log_file if log_file is not None else os.environ.get("LOG_FILE")
    if path:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        handlers.append(RotatingFileHandler(path, maxBytes=5 * 1024 * 1024, backupCount=3, encoding="utf-8"))
    for handler in handlers:
        handler.setFormatter(formatter)
        setattr(handler, _HANDLER_MARK, True)
        logger.addHandler(handler)
    logger.propagate = False  # uvicorn 등 루트 로거 설정과 겹쳐 두 번 찍히지 않게
    return logger


class RequestLogMiddleware:
    """ASGI 미들웨어. 가장 바깥에 두어 압축(GZip)까지 포함한 시간을 잰다."""

    def __init__(self, app, logger: logging.Logger = REQUEST_LOGGER):
        self.app = app
        self.logger = logger

    async def __call__(self, scope, receive, send):
        # /api 요청만 잰다(화면 정적 파일·/metrics는 제외). 응답 헤더에 X-Process-Time-Ms를 붙여 화면에서도 확인할 수 있게 한다.
        if scope["type"] != "http" or not scope.get("path", "").startswith("/api"):
            await self.app(scope, receive, send)
            return

        start = time.perf_counter()
        status = {"code": 500}

        async def send_with_timing(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
                elapsed = f"{(time.perf_counter() - start) * 1000:.1f}".encode()
                message = {**message, "headers": [*message.get("headers", []), (b"x-process-time-ms", elapsed)]}
            await send(message)

        try:
            await self.app(scope, receive, send_with_timing)
        except Exception:
            self._log(scope, 500, start, exc_info=True)
            raise
        self._log(scope, status["code"], start)

    def _log(self, scope, code: int, start: float, exc_info: bool = False) -> None:
        # 5xx는 ERROR, 4xx는 WARNING, 나머지는 INFO로 남긴다.
        ms = (time.perf_counter() - start) * 1000
        query = scope.get("query_string", b"").decode("latin-1")
        target = scope["path"] + (f"?{query}" if query else "")
        level = logging.ERROR if code >= 500 else logging.WARNING if code >= 400 else logging.INFO
        self.logger.log(level, "%s %s -> %s (%.1f ms)", scope.get("method", "-"), target, code, ms, exc_info=exc_info)
