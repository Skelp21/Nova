import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * If a part of the window crashes, only that part shows an error with a retry button
 * (instead of the whole window turning black).
 */
export class ErrorBoundary extends Component<{ children: ReactNode; name?: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.name ?? "ui"}]`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <div className="crash-title">Эта часть Yarvi сломалась</div>
        <div className="muted small crash-msg">{String(this.state.error.message || this.state.error)}</div>
        <button className="btn primary" onClick={() => this.setState({ error: null })}>
          Повторить
        </button>
      </div>
    );
  }
}
