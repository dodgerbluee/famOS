import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  fallback?: ReactNode | ((retry: () => void) => ReactNode);
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('widget error', error, info);
  }

  retry = () => this.setState({ error: null });

  render() {
    if (this.state.error) {
      if (typeof this.props.fallback === 'function') return this.props.fallback(this.retry);
      return this.props.fallback ?? (
        <div className="h-full flex items-center justify-center p-3">
          <p className="text-negative text-sm">This card failed to load</p>
        </div>
      );
    }
    return this.props.children;
  }
}
