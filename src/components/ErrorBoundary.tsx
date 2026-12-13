import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Ha ocurrido un error inesperado en la aplicación.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#D7DCE4] px-4 dark:bg-[#121316]">
          <div className="w-full max-w-md rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-6 text-center shadow-sm dark:border-[#262930] dark:bg-[#1A1C20]">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[#DC2626]/10 text-[#DC2626] dark:text-[#F87171]">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <h1 className="font-display text-lg font-bold text-[#14171F] dark:text-[#F1F3F5]">
              Algo salió mal en PhotoAudit
            </h1>
            <p className="mt-2 text-xs text-[#47505E] dark:text-[#9BA1AE]">
              Se ha detenido la pantalla para proteger tus datos. Puedes recargar la aplicación para
              continuar.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Recargar aplicación
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
