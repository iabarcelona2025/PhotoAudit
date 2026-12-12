import { Download, Play } from 'lucide-react';

export type ActiveTab = 'carpetas' | 'analizador' | 'decisiones' | 'tabla' | 'registro';

interface TopBarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  analyzerIssuesCount: number;
  pendingCount: number;
  totalGroups: number;
  logCount: number;
  canStartScan: boolean;
  isScanning: boolean;
  onStartScan: () => void;
  onExportCsv: () => void;
}

export function TopBar({
  activeTab,
  onSelectTab,
  analyzerIssuesCount,
  pendingCount,
  totalGroups,
  logCount,
  canStartScan,
  isScanning,
  onStartScan,
  onExportCsv,
}: TopBarProps) {
  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'carpetas', label: 'Carpetas' },
    {
      id: 'analizador',
      label: analyzerIssuesCount > 0 ? `Analizador (${analyzerIssuesCount})` : 'Analizador',
    },
    {
      id: 'decisiones',
      label: pendingCount > 0 ? `Decisiones (${pendingCount})` : 'Decisiones',
    },
    {
      id: 'tabla',
      label: totalGroups > 0 ? `Tabla (${totalGroups})` : 'Tabla',
    },
    {
      id: 'registro',
      label: logCount > 0 ? `Registro (${logCount})` : 'Registro',
    },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-[#E2E5EC] bg-[#FFFFFF]/95 backdrop-blur-sm dark:border-[#262930] dark:bg-[#121316]/95">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6">
        {/* Zone 1: Single-line brand wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('carpetas')}
          className="font-display text-base font-bold tracking-tight text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:text-[#2563EB] dark:text-[#F1F3F5] dark:hover:text-[#60A5FA]"
        >
          Comparador LAB vs MI
        </button>

        {/* Zone 2: 4 concise single-line navigation links */}
        <nav
          aria-label="Navegación principal"
          className="flex items-center gap-5 sm:gap-7 overflow-x-auto"
        >
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-4 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'text-[#14171F] dark:text-[#F1F3F5]'
                    : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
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

        {/* Zone 3: Single primary action */}
        <div className="shrink-0">
          {totalGroups > 0 && activeTab !== 'carpetas' ? (
            <button
              type="button"
              onClick={onExportCsv}
              className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
            >
              <Download className="h-3.5 w-3.5" />
              Exportar CSV
            </button>
          ) : (
            <button
              type="button"
              disabled={!canStartScan || isScanning}
              onClick={onStartScan}
              className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
            >
              <Play className="h-3.5 w-3.5" />
              {isScanning ? 'Analizando…' : 'Iniciar análisis'}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
