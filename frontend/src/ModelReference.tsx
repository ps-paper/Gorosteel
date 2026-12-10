import { statusText } from "./monitoring";
import type { ModelContributions, ReferenceReading } from "./simulation-model-feed";

export function ModelReference({ reference, retrospective, showSource = true }: {
  reference?: ReferenceReading; retrospective?: boolean; showSource?: boolean;
}) {
  if (!reference) return <p className="ops-panel-footnote">LDA 판정·건강지수 미확보</p>;
  return <div className="model-reference">
    <p><strong>LDA 판정 {statusText[reference.predicted]}</strong> · 건강지수 {reference.health.toFixed(2)} / 1.00</p>
    {showSource && <p className="ops-panel-footnote">{retrospective ? "원본 센서값으로 사후 산출" : "참고 근거"} · 모델 {reference.version}</p>}
    {reference.evidence && !reference.explanation && <p>{reference.evidence}</p>}
  </div>;
}

function ContributionBars({ data, directions, digits }: {
  data: ModelContributions; directions: [string, string]; digits: number;
}) {
  const max = Math.max(...data.contributions.map(({ value }) => Math.abs(value))) || 1;
  const signed = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: digits, signDisplay: "exceptZero" });
  return <>
    <p className="model-contribution-directions"><span>{directions[0]}</span><span>{directions[1]}</span></p>
    <ul className="model-contribution-bars">
      {data.contributions.map(({ sensor, value }) => <li key={sensor}>
        <strong>{sensor === "other" ? "기타 센서" : sensor}</strong>
        <span className="model-contribution-track" aria-hidden="true">
          <span className={value < 0 ? "negative" : "positive"} style={{ width: `${Math.abs(value) / max * 50}%` }} />
        </span>
        <span>{signed.format(value)}</span>
      </li>)}
    </ul>
  </>;
}

export function ModelEvidenceCharts({ reference }: { reference?: ReferenceReading }) {
  if (!reference) return null;
  if (!reference.explanation) return <p className="sim-muted">이 결과에는 모델 기여도 데이터가 없습니다.</p>;
  const { lda, health } = reference.explanation;
  const predicted = statusText[reference.predicted];
  const alternative = statusText[lda.alternative];
  const score = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
  return <div className="model-evidence-charts">
    <section className="model-evidence-panel" aria-label="LDA 센서 기여도">
      <h4>LDA가 ‘{predicted}’로 판단한 근거</h4>
      <p>‘{predicted}’와 차순위인 ‘{alternative}’ 사이의 점수 차이를 센서별로 나눴습니다.</p>
      <ContributionBars data={lda} directions={[`← ${alternative} 쪽`, `${predicted} 쪽 →`]} digits={2} />
      <p className="sim-muted">센서값 반영 전 점수 차이 {score.format(lda.baseline)} → 반영 후 {score.format(lda.total)}</p>
    </section>
    <section className="model-evidence-panel" aria-label="건강지수 센서 기여도">
      <h4>건강지수 {reference.health.toFixed(2)}의 근거</h4>
      <p>{health.method === "RF" ? "랜덤 포레스트" : "Ridge 회귀"}가 이 Cycle의 센서 특징으로 건강지수를 어떻게 조정했는지 보여줍니다.</p>
      <ContributionBars data={health} directions={["← 지수를 낮춘 신호", "지수를 높인 신호 →"]} digits={4} />
      <p className="sim-muted">모델 기준값 {health.baseline.toFixed(4)} → 센서 반영 후 {health.total.toFixed(4)}
        {(health.total < 0 || health.total > 1) && ` → 0~1 범위 적용 후 ${reference.health.toFixed(4)}`}</p>
    </section>
  </div>;
}
