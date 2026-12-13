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

  const headerBgUrl = `${import.meta.env.BASE_URL}assets/aistudio/Gemini_Generated_Image_xjcfi4xjcfi4xjcf_42d59bc0.jpeg`;

  return (
    <header className="relative z-30 overflow-hidden border-b border-[#1D3B52] bg-[linear-gradient(90deg,#081928_0%,#0F2C42_28%,#163952_50%,#183B53_100%)] text-white shadow-sm dark:border-[#243547]">
      {/* Panoramic background artwork anchored right (virtually complete) + seamless blue fade on PicReplant side */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex justify-end overflow-hidden select-none"
      >
        <div className="relative h-full shrink-0">
          <img
            src={headerBgUrl}
            alt=""
            className="block h-full w-auto max-w-none object-contain object-right"
          />
          {/* Seamless left-edge feather blending photo into the matching #183B53 blue gradient */}
          <div className="absolute inset-y-0 left-0 w-24 sm:w-40 lg:w-52 bg-[linear-gradient(90deg,#183B53_0%,rgba(24,59,83,0.82)_32%,rgba(24,59,83,0.34)_68%,transparent_100%)]" />
        </div>
        {/* Mobile readability scrim on left side (hidden on sm+ so artwork stays vivid) */}
        <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(8,25,40,0.88)_0%,rgba(15,44,66,0.68)_48%,transparent_84%)] sm:hidden" />
        {/* Subtle vertical harmonizing veil */}
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(7,20,32,0.22)_0%,transparent_35%,rgba(6,18,30,0.34)_100%)]" />
      </div>

      {/* Foreground header content: top brand/CTA band */}
      <div className="relative z-10 mx-auto flex min-h-[112px] sm:min-h-[140px] lg:min-h-[168px] xl:min-h-[184px] max-w-[1440px] items-start justify-between gap-4 px-4 pt-5 pb-4 sm:px-6 sm:pt-7">
        <div className="flex flex-col items-start gap-1.5">
          <button
            type="button"
            onClick={() => onSelectView('analizar')}
            className="inline-flex items-baseline gap-2.5 font-display text-3xl sm:text-4xl font-extrabold leading-none tracking-tight text-white whitespace-nowrap shrink-0 drop-shadow-[0_2px_10px_rgba(0,0,0,0.45)] transition-colors hover:text-[#93C5FD]"
          >
            <span>PicReplant</span>
            <span className="font-mono text-xs font-medium tracking-normal text-[#B3D2E8] tabular-nums">
              v{APP_VERSION}
            </span>
          </button>
          <p className="hidden sm:block max-w-sm text-xs font-medium text-[#C5DFEE]/90 drop-shadow-[0_1px_6px_rgba(0,0,0,0.45)]">
            Análisis forense local y reposición segura de fotografías
          </p>
        </div>

        {/* Zone 3: User account + primary CTA */}
        <div className="flex items-center gap-2 shrink-0">
          {userEmail ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onSelectView('cuenta')}
                title={userEmail}
                className="inline-flex items-center gap-2 rounded-lg border border-white/25 bg-[#091A29]/75 px-2.5 py-1.5 text-xs font-medium text-white backdrop-blur-md transition-colors hover:bg-[#0C2336]/90"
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
                className="inline-flex items-center justify-center rounded-lg border border-white/25 bg-[#091A29]/75 p-1.5 text-[#D2E3F0] backdrop-blur-md transition-colors hover:bg-[#0C2336]/90 hover:text-[#FCA5A5]"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuthModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-[#091A29]/75 px-3 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 backdrop-blur-md transition-colors hover:bg-[#0C2336]/90"
            >
              <LogIn className="h-3.5 w-3.5 text-[#60A5FA]" />
              Iniciar sesión
            </button>
          )}

          {problemCount > 0 ? (
            <button
              type="button"
              onClick={onDownloadProblemList}
              className="hidden sm:inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 shadow-sm transition-colors hover:bg-[#1D4ED8]"
            >
              <Download className="h-3.5 w-3.5" />
              Descargar .txt
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={onLoadSimulation}
              className="hidden sm:inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 shadow-sm transition-colors hover:bg-[#1D4ED8] disabled:opacity-45"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Simulación
            </button>
          )}
        </div>
      </div>

      {/* Bottom full-bleed translucent navigation strip preserving full legibility */}
      <div className="relative z-10 border-t border-white/15 bg-[#071624]/68 backdrop-blur-[3px]">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6">
          <nav
            aria-label="Pasos de auditoría"
            className="flex items-center gap-5 sm:gap-7 overflow-x-auto"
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
                  className={`relative py-3 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                    locked
                      ? 'cursor-not-allowed text-[#94B0C7] opacity-45'
                      : active
                        ? 'text-white'
                        : 'text-[#C6DCEB] hover:text-white'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-0.5 bg-[#60A5FA]"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </div>
    </header>
  );
}
