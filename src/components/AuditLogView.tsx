import { useMemo, useState } from 'react';
import { Download, FolderTree } from 'lucide-react';
import { formatBytes, formatTimeShort } from '../engine/format';
import { VirtualDirectoryAdapter } from '../engine/fsAdapter';
import { AuditLogEntry, DirectoryAdapter } from '../engine/types';

interface AuditLogViewProps {
  logs: AuditLogEntry[];
  labAdapter: DirectoryAdapter | null;
  miAdapter: DirectoryAdapter | null;
  onExportLogsCsv: () => void;
}

const ACTION_LABELS: Record<AuditLogEntry['action'], string> = {
  quarantine_lab: 'Cuarentena LAB',
  replace_lab: 'Sustitución LAB',
  quarantine_mi: 'Cuarentena MI',
  keep_lab: 'Mantener LAB',
  untouched: 'Sin tocar',
  skip: 'Saltado',
  import_mi_to_lab: 'Importado a LAB/_desde_MI',
  scan_summary: 'Resumen de escaneo',
  error: 'Error',
};

export function AuditLogView({
  logs,
  labAdapter,
  miAdapter,
  onExportLogsCsv,
}: AuditLogViewProps) {
  const [filterAction, setFilterAction] = useState<'all' | AuditLogEntry['action']>('all');
  const [showVirtualTree, setShowVirtualTree] = useState(false);

  const isVirtual =
    labAdapter instanceof VirtualDirectoryAdapter && miAdapter instanceof VirtualDirectoryAdapter;

  const filtered = useMemo(() => {
    if (filterAction === 'all') return logs;
    return logs.filter((l) => l.action === filterAction);
  }, [logs, filterAction]);

  return (
    <div className="mx-auto max-w-[1200px] space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E5EC] pb-4 dark:border-[#262930]">
        <div>
          <h2 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            Registro de operaciones y cuarentena
          </h2>
          <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
            Trazabilidad local de cada movimiento a cuarentena, sustitución e importación durante la
            sesión.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filtrar registro por tipo de acción"
            value={filterAction}
            onChange={(e) => setFilterAction(e.target.value as 'all' | AuditLogEntry['action'])}
            className="rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs text-[#14171F] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5]"
          >
            <option value="all">Todas las acciones ({logs.length})</option>
            {Object.entries(ACTION_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>

          {isVirtual && (
            <button
              type="button"
              onClick={() => setShowVirtualTree((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <FolderTree className="h-3.5 w-3.5" />
              {showVirtualTree ? 'Ocultar carpetas simuladas' : 'Ver carpetas simuladas'}
            </button>
          )}

          <button
            type="button"
            disabled={logs.length === 0}
            onClick={onExportLogsCsv}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar registro CSV
          </button>
        </div>
      </div>

      {/* Simulation folder structure verifier */}
      {isVirtual && showVirtualTree && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
            <h3 className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              Contenido actual en LAB ({labAdapter.label})
            </h3>
            <ul className="mt-2 space-y-1 font-mono text-[11px] text-[#5A6270] dark:text-[#C5CAD6]">
              {labAdapter.listAllPaths().map((p) => (
                <li key={p} className="truncate">
                  LAB/{p}
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
            <h3 className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              Contenido actual en MI ({miAdapter.label})
            </h3>
            <ul className="mt-2 space-y-1 font-mono text-[11px] text-[#5A6270] dark:text-[#C5CAD6]">
              {miAdapter.listAllPaths().map((p) => (
                <li key={p} className="truncate">
                  MI/{p}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Audit table */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] px-6 py-10 text-center text-sm text-[#5A6270] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#9BA1AE]">
          Todavía no se ha registrado ninguna operación.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E2E5EC] bg-[#F6F7F9] text-[11px] font-semibold text-[#5A6270] dark:border-[#282B33] dark:bg-[#16181C] dark:text-[#9BA1AE]">
                <th className="px-4 py-2.5">Hora</th>
                <th className="px-3 py-2.5">Acción</th>
                <th className="px-3 py-2.5">Detalle</th>
                <th className="px-3 py-2.5">Origen → Destino</th>
                <th className="px-4 py-2.5 text-right">Tamaño</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E5EC] dark:divide-[#262930]">
              {filtered.map((entry) => (
                <tr key={entry.id}>
                  <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap text-[#5A6270] dark:text-[#9BA1AE]">
                    {formatTimeShort(entry.timestamp)}
                  </td>
                  <td className="px-3 py-2.5 font-semibold whitespace-nowrap text-[#14171F] dark:text-[#F1F3F5]">
                    {ACTION_LABELS[entry.action]}
                  </td>
                  <td className="px-3 py-2.5 text-[#5A6270] dark:text-[#C5CAD6]">
                    {entry.summary}
                  </td>
                  <td className="max-w-[340px] px-3 py-2.5 font-mono text-[11px] text-[#14171F] dark:text-[#D5D9E2]">
                    {entry.sourcePath && <div className="truncate">{entry.sourcePath}</div>}
                    {entry.targetPath && (
                      <div className="truncate text-[#2563EB] dark:text-[#60A5FA]">
                        → {entry.targetPath}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#5A6270] dark:text-[#9BA1AE]">
                    {entry.bytes !== undefined ? formatBytes(entry.bytes) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
