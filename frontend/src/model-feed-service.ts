/*
 * 모델 판정 파일(model-feed) 불러오기.
 * VITE_SIMULATION_MODEL_ARTIFACT_URL(백엔드 /api/rigs/HYD-01/model-feed)에서 사이클별 4부품 판정을 한 번만 받아
 * 여러 화면이 같은 요청을 나눠 쓴다(cached). 마지막 사용 화면이 닫히면 진행 중인 요청을 취소한다.
 */
import { useEffect, useState } from "react";
import { requestJson } from "./api-client";
import { parseSimulationModelFeed } from "./simulation-model-feed";

type Feed = ReturnType<typeof parseSimulationModelFeed>;
const modelUrl = (import.meta.env.VITE_SIMULATION_MODEL_ARTIFACT_URL as string | undefined)?.trim();
let cached: Promise<Feed> | undefined;
let request: AbortController | undefined;
let consumers = 0;

function load() {
  if (!cached && modelUrl) {
    const controller = new AbortController();
    request = controller;
    // 판정 파일은 약 0.9 MB(압축)이고 2,205 Cycle을 검증하며 읽는다. 느린 노트북에서는 기본 5초를 넘길 수 있어 20초까지 기다린다.
    cached = requestJson(modelUrl, { signal: controller.signal, parse: parseSimulationModelFeed, timeoutMs: 20000 }).catch(error => {
      if (request === controller) { cached = undefined; request = undefined; }
      throw error;
    }).finally(() => { if (request === controller) request = undefined; });
  }
  return cached;
}

export function useModelFeed() {
  const [feed, setFeed] = useState<Feed>();
  const [status, setStatus] = useState<"loading" | "missing" | "loaded" | "error">(modelUrl ? "loading" : "missing");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!modelUrl) return;
    let active = true;
    consumers++;
    setStatus("loading");
    load()?.then(result => {
      if (active) { setFeed(result); setStatus("loaded"); }
    }).catch(() => {
      if (active) setStatus("error");
    });
    return () => {
      active = false;
      consumers--;
      // 같은 렌더에서 바로 새 구독 화면이 붙으면 요청을 다시 쓰도록, 취소는 한 박자 늦춰 판단한다.
      queueMicrotask(() => {
        if (!consumers && request) { request.abort(); request = undefined; cached = undefined; }
      });
    };
  }, [attempt]);
  return { feed, status, retry: () => setAttempt(value => value + 1) };
}

// 판정 파일 버전 이름으로 출처를 구분한다: uci-label-* = 실험 라벨 대체본, model-* = 학습에서 뺀 블록에 대한 모델 예측.
export const isExperimentalLabelFeed = (version?: string) => version?.startsWith("uci-label-") ?? false;

export function modelSource(version?: string) {
  return isExperimentalLabelFeed(version) ? "UCI 실험 라벨 · 운전 판정 (모델 결과 파일 없음)"
    : version?.startsWith("model-") ? `모델 판정 · 학습에서 뺀 블록 예측 · ${version.slice(6)}`
    : version ? `팀 모델 · ${version}` : "UCI 실험 상태 기반 · 모델 미연동";
}
