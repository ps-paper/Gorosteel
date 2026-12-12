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
      // Allow a replacement subscriber in the same render to reuse the request.
      queueMicrotask(() => {
        if (!consumers && request) { request.abort(); request = undefined; cached = undefined; }
      });
    };
  }, [attempt]);
  return { feed, status, retry: () => setAttempt(value => value + 1) };
}

export const isExperimentalLabelFeed = (version?: string) => version?.startsWith("uci-label-") ?? false;

export function modelSource(version?: string) {
  return isExperimentalLabelFeed(version) ? "UCI 실험 라벨 · 운전 판정 (모델 결과 파일 없음)"
    : version?.startsWith("model-") ? `모델 판정 · 학습에서 뺀 블록 예측 · ${version.slice(6)}`
    : version ? `팀 모델 · ${version}` : "UCI 실험 상태 기반 · 모델 미연동";
}
