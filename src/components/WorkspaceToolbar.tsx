import { FolderOpen, HardDrive, Moon, Save, Sun, Trash2 } from 'lucide-react';

interface WorkspaceToolbarProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  primaryDisplayPath: string | null;
  totalPrimary: number;
  problemCount: number;
  coveredProblemCount: number;
  replacementsCount: number;
  activeSessionName: string | null;
  onJumpSessions: () => void;
  onSyncActiveSession?: () => void;
  onJumpReplacements: () => void;
  onClearSession: () => void;
  hasSessionData: boolean;
  isCompareLocked?: boolean;
}

export function WorkspaceToolbar({
  theme,
  onToggleTheme,
  primaryDisplayPath,
  totalPrimary,
  problemCount,
  coveredProblemCount,
  replacementsCount,
  activeSessionName,
  onJumpSessions,
  onSyncActiveSession,
  onJumpReplacements,
  onClearSession,
  hasSessionData,
  isCompareLocked = false,
}: WorkspaceToolbarProps) {
  return (
    <div className="border-b border-[#C1C9D6] bg-[#D7DCE4] dark:border-[#262930] dark:bg-[#16181C]">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-2.5 sm:px-6">
        {/* Left: Quiet unboxed session summary */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#47505E] dark:text-[#9BA1AE] tabular-nums">
          {activeSessionName && (
            <>
              <button
                type="button"
                onClick={onJumpSessions}
                className="inline-flex items-center gap-1.5 font-semibold text-[#2563EB] hover:underline dark:text-[#60A5FA]"
              >
                <HardDrive className="h-3.5 w-3.5 shrink-0" />
                Sesión: {activeSessionName}
              </button>
              <span aria-hidden="true">·</span>
            </>
          )}

          {primaryDisplayPath ? (
            <>
              <span className="inline-flex items-center gap-1.5">
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                Ruta:{' '}
                <strong className="break-all font-mono text-[#14171F] dark:text-[#F1F3F5]">
                  {primaryDisplayPath}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Analizadas{' '}
                <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                  {totalPrimary}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  problemCount > 0
                    ? 'font-semibold text-[#DC2626] dark:text-[#F87171]'
                    : 'font-semibold text-[#16A34A] dark:text-[#4ADE80]'
                }
              >
                {problemCount} con problemas
              </span>
              {replacementsCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    disabled={isCompareLocked}
                    title={
                      isCompareLocked
                        ? 'Disponible cuando termine el análisis completo de la carpeta'
                        : undefined
                    }
                    onClick={onJumpReplacements}
                    className="font-semibold text-[#2563EB] hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline dark:text-[#60A5FA]"
                  >
                    {replacementsCount > coveredProblemCount
                      ? `${coveredProblemCount}/${problemCount} con repuesto (${replacementsCount} candidatos)`
                      : `${coveredProblemCount}/${problemCount} con repuesto`}
                  </button>
                </>
              )}
            </>
          ) : (
            <span>
              Fotos 100 % locales en tu ordenador · Sesiones e histórico privados por cuenta
            </span>
          )}
        </div>

        {/* Right: Sync active session + Reset + Theme switch */}
        <div className="flex items-center gap-2">
          {activeSessionName && onSyncActiveSession && (
            <button
              type="button"
              onClick={onSyncActiveSession}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/35 bg-[#2563EB]/10 px-3 py-1.5 text-xs font-semibold text-[#2563EB] whitespace-nowrap shrink-0 transition-colors hover:bg-[#2563EB]/15 dark:text-[#60A5FA]"
            >
              <Save className="h-3.5 w-3.5" />
              Guardar en sesión
            </button>
          )}

          {hasSessionData && (
            <button
              type="button"
              onClick={onClearSession}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#47505E] whitespace-nowrap shrink-0 transition-colors hover:text-[#DC2626] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:text-[#F87171]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Limpiar análisis
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a estudio oscuro'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:bg-[#CED5DF] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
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
