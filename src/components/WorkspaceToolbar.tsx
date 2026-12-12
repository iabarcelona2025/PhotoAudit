import { Moon, Sun } from 'lucide-react';
import { OperationMode } from '../engine/types';

export interface WorkspaceStats {
  totalLab: number;
  totalMi: number;
  pendingDecisions: number;
  damagedLab: number;
  suspectLab: number;
  thumbnailsLab: number;
  onlyMi: number;
}

interface WorkspaceToolbarProps {
  mode: OperationMode;
  onChangeMode: (mode: OperationMode) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  stats: WorkspaceStats | null;
  isSimulation: boolean;
  onJumpPending: () => void;
}

export function WorkspaceToolbar({
  mode,
  onChangeMode,
  theme,
  onToggleTheme,
  stats,
  isSimulation,
  onJumpPending,
}: WorkspaceToolbarProps) {
  return (
    <div className="border-b border-[#E2E5EC] bg-[#F6F7F9] dark:border-[#262930] dark:bg-[#16181C]">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-2.5 sm:px-6">
        {/* Left: Mode segmented control (functional buttons) */}
        <div className="flex flex-wrap items-center gap-4">
          <div
            role="group"
            aria-label="Modo de operación sobre carpeta MI"
            className="inline-flex items-center rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] p-0.5 dark:border-[#282B33] dark:bg-[#121316]"
          >
            <button
              type="button"
              onClick={() => onChangeMode('copiar')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                mode === 'copiar'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
              }`}
            >
              Modo Copiar · No tocar MI
            </button>
            <button
              type="button"
              onClick={() => onChangeMode('mover')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                mode === 'mover'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
              }`}
            >
              Modo Mover · Cuarentena MI
            </button>
          </div>

          <span className="hidden lg:inline text-xs text-[#5A6270] dark:text-[#9BA1AE]">
            LAB siempre protegida · sustituciones a{' '}
            <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
              LAB/_cuarentena_LAB/
            </span>
            {isSimulation && ' · Entorno de simulación activo'}
          </span>
        </div>

        {/* Right: Quiet unboxed tabular stats + Theme toggle */}
        <div className="flex flex-wrap items-center gap-4">
          {stats && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
              <span>
                LAB <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">{stats.totalLab}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                MI <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">{stats.totalMi}</strong>
              </span>
              <span aria-hidden="true">·</span>
              {stats.pendingDecisions > 0 ? (
                <button
                  type="button"
                  onClick={onJumpPending}
                  className="font-semibold text-[#D97706] hover:underline dark:text-[#F59E0B] whitespace-nowrap shrink-0"
                >
                  {stats.pendingDecisions} pendientes de decisión
                </button>
              ) : (
                <span className="text-[#16A34A] dark:text-[#4ADE80]">0 pendientes</span>
              )}
              <span aria-hidden="true">·</span>
              <span>
                Solo MI <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">{stats.onlyMi}</strong>
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a estudio oscuro'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F1F3F7] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-3.5 w-3.5" />
                Modo claro
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5" />
                Estudio oscuro
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
