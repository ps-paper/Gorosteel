"""NFR-01 응답 시간 측정 (WBS 5.2 시스템 테스트). 표준 라이브러리만 쓴다.

화면이 부르는 API를 실제 서버에 각각 N회(기본 10회) 호출해 걸린 시간을 잰다.
- 전체 시간: 요청을 보내고 응답을 다 받아 압축을 풀 때까지 (화면이 체감하는 시간에 가까움)
- 서버 시간: 응답 헤더 X-Process-Time-Ms (서버가 헤더를 보내기까지, NFR-10 미들웨어)
- 진단 저장은 화면처럼 실행 전체(JSON)를 PUT한다. --cycles 사이클 × 4부품 관측을 넣는다.
수용 기준(요구사항 NFR-01): 모든 호출이 2초 이내.

실행 (서버를 먼저 띄운 뒤):
  python backend/scripts/measure_response.py --base http://127.0.0.1:8000 --out result.json
측정용 가상 운전은 끝나면 지운다.
"""
import argparse
import gzip
import json
import statistics
import time
import urllib.error
import urllib.request

LIMIT_MS = 2000
COMPONENTS = ("cooler", "valve", "pump", "accumulator")


def request(base, method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers={
        "Accept-Encoding": "gzip", "Content-Type": "application/json"})
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            raw = response.read()
            status, headers = response.status, response.headers
    except urllib.error.HTTPError as error:
        raw, status, headers = error.read(), error.code, error.headers
    if headers.get("Content-Encoding") == "gzip":
        raw = gzip.decompress(raw)
    total = (time.perf_counter() - start) * 1000
    server = headers.get("X-Process-Time-Ms")
    return status, raw, total, float(server) if server else None


def run_payload(run_id, cycles, version):
    reading = {"predicted": "normal", "label": 0, "probabilities": {"normal": 0.97, "observe": 0.02, "caution": 0.01, "risk": 0.0},
               "health": 0.95, "riskScore": 0.12, "rank": 1, "rulCycles": None, "rulLowerCycles": None, "held": False}
    now = int(time.time() * 1000)
    return {"id": run_id, "status": "RUNNING", "seed": 1, "startedAt": now, "finishedAt": None, "modelVersion": version,
            "observations": [{"cycle": c, "source": c - 1, "models": {k: dict(reading) for k in COMPONENTS}}
                             for c in range(1, cycles + 1)]}


def measure(base, name, method, path, runs, body=None, expect=(200,)):
    totals, servers, size = [], [], 0
    for _ in range(runs):
        status, raw, total, server = request(base, method, path, body)
        if status not in expect:
            raise SystemExit(f"{name}: {method} {path} -> {status} {raw[:200]!r}")
        totals.append(total)
        servers.append(server)
        size = len(raw)
    known = [s for s in servers if s is not None]
    return {"name": name, "method": method, "path": path, "runs": runs, "bytes": size,
            "meanMs": round(statistics.mean(totals), 1), "maxMs": round(max(totals), 1),
            "serverMaxMs": round(max(known), 1) if known else None, "pass": max(totals) < LIMIT_MS}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default="http://127.0.0.1:8000")
    parser.add_argument("--runs", type=int, default=10)
    parser.add_argument("--cycles", type=int, default=300, help="진단 저장 측정에 넣을 사이클 수 (화면 한 번의 가상 운전보다 넉넉하게)")
    parser.add_argument("--out")
    args = parser.parse_args()
    base, runs = args.base.rstrip("/"), args.runs

    status, raw, _, _ = request(base, "GET", "/api/health")
    health = json.loads(raw)
    version = health.get("modelVersion")
    status, raw, _, _ = request(base, "GET", "/api/scenarios?component=pump")
    scenario = json.loads(raw)[0]["id"]

    results = [
        measure(base, "상태 확인", "GET", "/api/health", runs),
        measure(base, "진단 피드 (모델 판정·위험 점수·순위, 2,205사이클)", "GET", "/api/rigs/HYD-01/model-feed", runs),
        measure(base, "P-F 곡선", "GET", "/api/rigs/HYD-01/pf-curves", runs),
        measure(base, "RUL 계산 (펌프 시나리오, 40사이클 경과)", "GET", f"/api/scenarios/{scenario}/rul?step=40", runs),
    ]
    run_id = f"nfr01-{int(time.time())}"
    payload = run_payload(run_id, args.cycles, version)
    request(base, "POST", "/api/maintenance-runs", payload)
    try:
        results += [
            measure(base, f"진단 저장 ({args.cycles}사이클 × 4부품)", "PUT", f"/api/maintenance-runs/{run_id}", runs, payload),
            measure(base, "진단 이력 조회 (펌프, 500건)", "GET", f"/api/diagnoses?run_id={run_id}&component=pump&limit=500", runs),
            measure(base, "2주 리포트 미리보기", "GET", f"/api/reports/preview?run_id={run_id}", runs),
        ]
    finally:
        request(base, "DELETE", f"/api/maintenance-runs/{run_id}")

    summary = {"base": base, "modelVersion": version, "limitMs": LIMIT_MS, "allPass": all(r["pass"] for r in results),
               "measuredAt": time.strftime("%Y-%m-%d %H:%M:%S"), "results": results}
    for r in results:
        server = f"{r['serverMaxMs']:>7.1f}" if r["serverMaxMs"] is not None else "      -"
        print(f"{'통과' if r['pass'] else '실패'}  평균 {r['meanMs']:>7.1f} ms  최대 {r['maxMs']:>7.1f} ms  서버 최대 {server} ms  "
              f"{r['bytes']:>9,} B  {r['name']}")
    print("NFR-01 (2초 이내):", "전부 통과" if summary["allPass"] else "실패 있음")
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
