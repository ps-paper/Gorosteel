import { Component, lazy, Suspense } from "react";
import type { ReactNode } from "react";

const loadFactoryViewportModule = () => import("./FactoryViewport");

export const LazyFactoryViewport = lazy(() =>
  loadFactoryViewportModule().then((module) => ({ default: module.FactoryViewport })),
);

let rigPreloaded = false;
export function preloadRigView() {
  if (rigPreloaded) return;
  rigPreloaded = true;
  void loadFactoryViewportModule()
    .then((module) => module.prewarmFactoryStage())
    .catch(() => {
      rigPreloaded = false;
    });
}

if (typeof window !== "undefined" && (window.location.pathname === "/" || window.location.pathname.startsWith("/rig"))) {
  preloadRigView();
}

export class ThreeDErrorBoundary extends Component<
  { children: ReactNode; onEquipment?: () => void; compact?: boolean },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  retry = () => this.setState((state) => ({ failed: false, attempt: state.attempt + 1 }));

  render() {
    if (this.state.failed) {
      return (
        <section className={`viewer-error ${this.props.compact ? "viewer-error-compact" : ""}`} role="alert">
          <div>
            <h2>3D 설비 화면을 불러오지 못했습니다</h2>
            <p>재시도하거나 대시보드 카드에서 진단 결과를 확인할 수 있습니다.</p>
          </div>
          <div className="viewer-error-actions">
            <button type="button" className="primary-button" onClick={this.retry}>
              3D 화면 재시도
            </button>
            {this.props.onEquipment && (
              <button type="button" className="secondary-button" onClick={this.props.onEquipment}>
                대시보드로 돌아가기
              </button>
            )}
          </div>
        </section>
      );
    }
    return <div key={this.state.attempt}>{this.props.children}</div>;
  }
}

export function FactorySuspense({
  children,
  fallbackText = "공장 3D 장면 불러오는 중…",
  compact = false,
  onEquipment,
}: {
  children: ReactNode;
  fallbackText?: string;
  compact?: boolean;
  onEquipment?: () => void;
}) {
  return (
    <ThreeDErrorBoundary onEquipment={onEquipment} compact={compact}>
      <Suspense
        fallback={
          <div className={`panel rig-loading ${compact ? "rig-loading-compact" : ""}`} role="status">
            {fallbackText}
          </div>
        }
      >
        {children}
      </Suspense>
    </ThreeDErrorBoundary>
  );
}
