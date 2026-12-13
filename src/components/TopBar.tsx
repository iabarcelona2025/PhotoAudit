import { Download, FlaskConical, LogIn, LogOut } from 'lucide-react';
import { APP_VERSION } from '../version';

export type ActiveView = 'analizar' | 'buscar' | 'repuestos' | 'cuenta' | 'guia';

interface TopBarProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  problemCount: number;
  replacementsCount: number;
  pendingReplacementsCount: number;
  sessionsCount: number;
  userEmail: string | null;
  userDisplayName: string | null;
  onOpenAuthModal: () => void;
  onSignOut: () => void;
  onDownloadProblemList: () => void;
  onLoadSimulation: () => void;
  isBusy: boolean;
  isCompareLocked?: boolean;
}

export function TopBar({
  activeView,
  onSelectView,
  problemCount,
  replacementsCount,
  pendingReplacementsCount,
  sessionsCount,
  userEmail,
  userDisplayName,
  onOpenAuthModal,
  onSignOut,
  onDownloadProblemList,
  onLoadSimulation,
  isBusy,
  isCompareLocked = false,
}: TopBarProps) {
  const navItems: Array<{ id: ActiveView; label: string }> = [
    {
      id: 'analizar',
      label: problemCount > 0 ? `1. Analizar carpeta (${problemCount})` : '1. Analizar carpeta',
    },
    { id: 'buscar', label: '2. Buscar repuestos' },
    {
      id: 'repuestos',
      label:
        pendingReplacementsCount > 0
          ? `Repuestos encontrados (${pendingReplacementsCount})`
          : replacementsCount > 0
            ? `Repuestos encontrados (${replacementsCount})`
            : 'Repuestos encontrados',
    },
    {
      id: 'cuenta',
      label:
        sessionsCount > 0
          ? `Sesiones e histórico (${sessionsCount})`
          : 'Sesiones e histórico',
    },
    { id: 'guia', label: 'Guía' },
  ];

  const userShortLabel = userDisplayName?.trim() || userEmail?.split('@')[0] || '';

  return (
    <header className="sticky top-0 z-30 border-b border-[#C1C9D6] bg-[#E6EBF1]/95 backdrop-blur-sm dark:border-[#262930] dark:bg-[#121316]/95">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-6 px-4 sm:px-6">
        {/* Zone 1: Single-line brand wordmark + version */}
        <button
          type="button"
          onClick={() => onSelectView('analizar')}
          className="inline-flex items-baseline gap-2.5 font-display text-2xl sm:text-[26px] font-extrabold leading-none tracking-tight text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:text-[#2563EB] dark:text-[#F1F3F5] dark:hover:text-[#60A5FA]"
        >
          <span>PhotoAudit</span>
          <span className="font-mono text-xs font-medium tracking-normal text-[#47505E] tabular-nums dark:text-[#8A92A0]">
            v{APP_VERSION}
          </span>
        </button>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Pasos de auditoría"
          className="flex items-center gap-5 sm:gap-6 overflow-x-auto"
        >
          {navItems.map((item) => {
            const active = activeView === item.id;
            const locked = item.id === 'repuestos' && isCompareLocked;
            return (
              <button
                key={item.id}
                type="button"
                disabled={locked}
                title={
                  locked
                    ? 'Disponible cuando termine el análisis completo de la carpeta'
                    : undefined
                }
                onClick={() => onSelectView(item.id)}
                className={`relative py-5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                  locked
                    ? 'cursor-not-allowed text-[#8A92A0] opacity-50 dark:text-[#6B7280]'
                    : active
                      ? 'text-[#14171F] dark:text-[#F1F3F5]'
                      : 'text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                }`}
              >
                {item.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-[#2563EB] dark:bg-[#3B82F6]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: User account + primary CTA */}
        <div className="flex items-center gap-2 shrink-0">
          {userEmail ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onSelectView('cuenta')}
                title={userEmail}
                className="inline-flex items-center gap-2 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] px-2.5 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#2563EB] text-[10px] font-bold text-white">
                  {userShortLabel.charAt(0).toUpperCase() || 'U'}
                </span>
                <span className="hidden max-w-[120px] truncate xl:inline">{userShortLabel}</span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                title="Cerrar sesión"
                aria-label="Cerrar sesión"
                className="inline-flex items-center justify-center rounded-lg border border-[#C1C9D6] p-1.5 text-[#47505E] hover:text-[#DC2626] dark:border-[#282B33] dark:text-[#9BA1AE] dark:hover:text-[#F87171]"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuthModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 text-xs font-semibold text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <LogIn className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
              Iniciar sesión
            </button>
          )}

          {problemCount > 0 ? (
            <button
              type="button"
              onClick={onDownloadProblemList}
              className="hidden sm:inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8]"
            >
              <Download className="h-3.5 w-3.5" />
              Descargar .txt
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={onLoadSimulation}
              className="hidden sm:inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8] disabled:opacity-45"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Simulación
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
