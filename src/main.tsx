import { StrictMode, Component, Suspense, lazy } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppRoot } from './AppRoot';
import { getCurrentAuthenticatedUid, logTempleError } from './service/firebaseSyncService';
import './index.css';

interface Props {
  children?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    errorInfo: null
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
    logTempleError(getCurrentAuthenticatedUid(), 'APP_RUNTIME', error.message, {
      stack: error.stack || '',
      componentStack: errorInfo.componentStack || '',
    });
    this.setState({
      error,
      errorInfo
    });
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: '20px', background: '#ffebee', color: '#c62828', fontFamily: 'monospace', height: '100vh', overflow: 'auto' }}>
          <h1>React Crashed</h1>
          <h2>{this.state.error?.message}</h2>
          <pre>{this.state.error?.stack}</pre>
          <hr />
          <pre>{this.state.errorInfo?.componentStack}</pre>
        </div>
      );
    }

    return this.props.children;
  }
}

const AdminPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('preview') === 'admin'
  ? lazy(() => import('./components/MasterAdminPreview'))
  : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {AdminPreview ? (
        <Suspense fallback={<p className="p-6 text-sm text-slate-500">미리보기를 불러오는 중입니다.</p>}>
          <AdminPreview />
        </Suspense>
      ) : <AppRoot />}
    </ErrorBoundary>
  </StrictMode>,
);

