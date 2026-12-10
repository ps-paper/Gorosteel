"""NFR-10 요청·오류 로그 시험. httpx 없이 ASGI 호출로 확인한다."""
import asyncio
import logging
import tempfile
import unittest
from pathlib import Path

from app.request_log import RequestLogMiddleware, configure_logging


async def ok_app(scope, receive, send):
    code = 404 if scope["path"].endswith("/missing") else 200
    await send({"type": "http.response.start", "status": code, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": b"{}"})


async def broken_app(scope, receive, send):
    raise RuntimeError("boom")


def call(app, path, query=b""):
    sent = []

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "GET", "path": path, "query_string": query, "headers": []}
    asyncio.run(app(scope, receive, send))
    return sent


class RequestLogTest(unittest.TestCase):
    def test_api_request_is_logged_with_query_status_and_time_header(self):
        logger = logging.getLogger("test.request.ok")
        with self.assertLogs(logger, level="INFO") as logs:
            sent = call(RequestLogMiddleware(ok_app, logger), "/api/scenarios/pump-01/rul", b"step=40")
        self.assertEqual(len(logs.records), 1)
        record = logs.records[0]
        self.assertEqual(record.levelno, logging.INFO)
        self.assertRegex(record.getMessage(), r"^GET /api/scenarios/pump-01/rul\?step=40 -> 200 \(\d+\.\d ms\)$")
        headers = dict(sent[0]["headers"])
        self.assertIn(b"x-process-time-ms", headers)
        float(headers[b"x-process-time-ms"])

    def test_client_error_is_warning_and_screen_files_are_not_logged(self):
        logger = logging.getLogger("test.request.levels")
        with self.assertLogs(logger, level="INFO") as logs:
            call(RequestLogMiddleware(ok_app, logger), "/api/missing")
            call(RequestLogMiddleware(ok_app, logger), "/assets/index.js")
        self.assertEqual(len(logs.records), 1)
        self.assertEqual(logs.records[0].levelno, logging.WARNING)
        self.assertIn("-> 404", logs.records[0].getMessage())

    def test_exception_is_logged_as_error_with_stack_and_reraised(self):
        logger = logging.getLogger("test.request.error")
        with self.assertLogs(logger, level="ERROR") as logs:
            with self.assertRaises(RuntimeError):
                call(RequestLogMiddleware(broken_app, logger), "/api/health")
        self.assertIn("-> 500", logs.records[0].getMessage())
        self.assertIsNotNone(logs.records[0].exc_info)

    def test_log_file_and_level_come_from_settings(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "logs" / "gorosteel.log"
            logger = configure_logging(level="warning", log_file=str(path))
            try:
                self.assertEqual(logger.level, logging.WARNING)
                configure_logging(level="info", log_file=str(path))  # 다시 불러도 처리기는 2개(화면+파일)
                self.assertEqual(len(logger.handlers), 2)
                logging.getLogger("app.request").info("GET /api/health -> 200 (1.0 ms)")
                for handler in logger.handlers:
                    handler.flush()
                self.assertIn("INFO app.request GET /api/health -> 200", path.read_text(encoding="utf-8"))
            finally:
                for handler in list(logger.handlers):
                    logger.removeHandler(handler)
                    handler.close()
                logger.propagate = True


if __name__ == "__main__":
    unittest.main()
