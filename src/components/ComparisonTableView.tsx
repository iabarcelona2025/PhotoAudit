import { useMemo, useState } from 'react';
import {
  Download,
  Eye,
  FolderInput,
  Search,
} from 'lucide-react';
import {
  formatAlertLabel,
  formatBytes,
  formatDecisionLabel,
  formatHealthLabel,
  formatMatchMethodLabel,
  formatResolutionCompact,
} from '../engine/format';
import {
  ComparisonGroup,
  HealthStatus,
  IMPORT_FROM_MI_DIR,
} from '../engine/types';

export type TableFilterKey =
  | 'all'
  | 'requires_decision'
  | 'lab_issues'
  | 'thumbnails'
  | 'sha256'
  | 'dhash'
  | 'only_mi'
  | 'only_lab'
  | 'resolved';

interface ComparisonTableViewProps {
  groups: ComparisonGroup[];
  busyGroupId: string | null;
  isBatchImporting: boolean;
  onInspectGroup: (groupId: string) => void;
  onImportSingleMi: (group: ComparisonGroup) => Promise<void>;
  onImportAllMiOnly: (targets: ComparisonGroup[]) => Promise<void>;
  onExportCsv: (rows: ComparisonGroup[], suffix: string) => void;
}

function healthColor(health: HealthStatus): string {
  if (health === 'sana') return 'text-[#16A34A] dark:text-[#4ADE80]';
  if (health === 'sospechosa') return 'text-[#D97706] dark:text-[#FBBF24]';
  return 'text-[#DC2626] dark:text-[#F87171]';
}

export function ComparisonTableView({
  groups,
  busyGroupId,
  isBatchImporting,
  onInspectGroup,
  onImportSingleMi,
  onImportAllMiOnly,
  onExportCsv,
}: ComparisonTableViewProps) {
  const [filter, setFilter] = useState<TableFilterKey>('all');
  const [healthFilter, setHealthFilter] = useState<'all' | HealthStatus>('all');
  const [search, setSearch] = useState('');

  const miOnlyEligible = useMemo(
    () =>
      groups.filter(
        (g) => g.alertKind === 'only_mi' && g.mi && g.decision !== 'imported_to_lab'
      ),
    [groups]
  );

  const miOnlyHealthy = useMemo(
    () => miOnlyEligible.filter((g) => g.mi?.health === 'sana'),
    [miOnlyEligible]
  );

  const counts = useMemo(() => {
    return {
      all: groups.length,
      requires_decision: groups.filter(
        (g) => g.requiresDecision && (g.decision === 'pending' || g.decision === 'skipped')
      ).length,
      lab_issues: groups.filter((g) => g.lab && g.lab.health !== 'sana').length,
      thumbnails: groups.filter((g) => g.alertKind === 'possible_lab_thumbnail').length,
      sha256: groups.filter((g) => g.matchMethod === 'sha256').length,
      dhash: groups.filter(
        (g) => g.matchMethod === 'dhash' || g.matchMethod === 'dhash_top'
      ).length,
      only_mi: groups.filter((g) => g.alertKind === 'only_mi').length,
      only_lab: groups.filter((g) => g.alertKind === 'only_lab').length,
      resolved: groups.filter(
        (g) =>
          g.decision === 'replaced_lab' ||
          g.decision === 'kept_lab' ||
          g.decision === 'untouched' ||
          g.decision === 'imported_to_lab'
      ).length,
    };
  }, [groups]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups.filter((g) => {
      if (filter === 'requires_decision') {
        if (!(g.requiresDecision && (g.decision === 'pending' || g.decision === 'skipped'))) {
          return false;
        }
      } else if (filter === 'lab_issues') {
        if (!g.lab || g.lab.health === 'sana') return false;
      } else if (filter === 'thumbnails') {
        if (g.alertKind !== 'possible_lab_thumbnail') return false;
      } else if (filter === 'sha256') {
        if (g.matchMethod !== 'sha256') return false;
      } else if (filter === 'dhash') {
        if (g.matchMethod !== 'dhash' && g.matchMethod !== 'dhash_top') return false;
      } else if (filter === 'only_mi') {
        if (g.alertKind !== 'only_mi') return false;
      } else if (filter === 'only_lab') {
        if (g.alertKind !== 'only_lab') return false;
      } else if (filter === 'resolved') {
        if (
          g.decision !== 'replaced_lab' &&
          g.decision !== 'kept_lab' &&
          g.decision !== 'untouched' &&
          g.decision !== 'imported_to_lab'
        ) {
          return false;
        }
      }

      if (healthFilter !== 'all') {
        const matchesHealth =
          g.lab?.health === healthFilter || g.mi?.health === healthFilter;
        if (!matchesHealth) return false;
      }

      if (q) {
        const hay = [
          g.id,
          g.lab?.relativePath ?? '',
          g.mi?.relativePath ?? '',
          g.alertSummary,
          formatMatchMethodLabel(g.matchMethod),
          formatDecisionLabel(g.decision),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [groups, filter, healthFilter, search]);

  const filterButtons: Array<{ key: TableFilterKey; label: string; count: number }> = [
    { key: 'all', label: 'Todos', count: counts.all },
    { key: 'requires_decision', label: 'Pendientes', count: counts.requires_decision },
    { key: 'lab_issues', label: 'LAB dañada/sospechosa', count: counts.lab_issues },
    { key: 'thumbnails', label: 'Miniaturas LAB', count: counts.thumbnails },
    { key: 'sha256', label: 'SHA-256', count: counts.sha256 },
    { key: 'dhash', label: 'dHash / Mitad sup.', count: counts.dhash },
    { key: 'only_mi', label: 'Solo en MI', count: counts.only_mi },
    { key: 'only_lab', label: 'Solo en LAB', count: counts.only_lab },
    { key: 'resolved', label: 'Resueltos', count: counts.resolved },
  ];

  if (groups.length === 0) {
    return (
      <div className="mx-auto max-w-[960px] px-4 py-14 text-center sm:px-6">
        <div className="mx-auto max-w-md space-y-2 rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-8 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <h2 className="text-base font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            Tabla comparativa vacía
          </h2>
          <p className="text-sm text-[#5A6270] dark:text-[#9BA1AE]">
            Ejecuta un análisis en la pestaña Carpetas para inspeccionar coincidencias, estados de
            integridad y exportar resultados a CSV.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6">
      {/* Bring MI-only photos to LAB/_desde_MI/ banner */}
      {miOnlyEligible.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] px-5 py-3.5 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              {miOnlyEligible.length}{' '}
              {miOnlyEligible.length === 1
                ? 'foto existe solo en MI'
                : 'fotos existen solo en MI'}
            </p>
            <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
              Puedes traerlas a{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                LAB/{IMPORT_FROM_MI_DIR}/
              </span>{' '}
              manteniendo sus subcarpetas originales de MI.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {miOnlyHealthy.length > 0 && (
              <button
                type="button"
                disabled={isBatchImporting}
                onClick={() => void onImportAllMiOnly(miOnlyHealthy)}
                className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50 whitespace-nowrap"
              >
                <FolderInput className="h-3.5 w-3.5" />
                {isBatchImporting
                  ? 'Importando…'
                  : `Traer ${miOnlyHealthy.length} sanas a LAB/${IMPORT_FROM_MI_DIR}/`}
              </button>
            )}
            {miOnlyEligible.length > miOnlyHealthy.length && (
              <button
                type="button"
                disabled={isBatchImporting}
                onClick={() => void onImportAllMiOnly(miOnlyEligible)}
                className="rounded-lg border border-[#E2E5EC] px-3.5 py-2 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] disabled:opacity-50 dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
              >
                Traer todas ({miOnlyEligible.length})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Filter & Search Toolbar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Segmented filter tabs */}
          <div
            role="tablist"
            aria-label="Filtros de comparación"
            className="flex flex-wrap items-center gap-1 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] p-1 dark:border-[#282B33] dark:bg-[#121316]"
          >
            {filterButtons.map((btn) => {
              const active = filter === btn.key;
              return (
                <button
                  key={btn.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(btn.key)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 tabular-nums transition-colors ${
                    active
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                  }`}
                >
                  {btn.label} ({btn.count})
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onExportCsv(filtered, `comparacion_${filter}`)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              CSV vista ({filtered.length})
            </button>
            <button
              type="button"
              onClick={() => onExportCsv(groups, 'comparacion_completa')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              CSV completo
            </button>
          </div>
        </div>

        {/* Search & Health Select */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5A6270] dark:text-[#9BA1AE]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nombre, subcarpeta, método o diagnóstico…"
              className="w-full rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] py-2 pl-9 pr-3 text-xs text-[#14171F] placeholder:text-[#8A92A0] focus:border-[#2563EB] focus:outline-none dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:placeholder:text-[#6B7280]"
            />
          </div>

          <select
            aria-label="Filtrar por estado de integridad"
            value={healthFilter}
            onChange={(e) => setHealthFilter(e.target.value as 'all' | HealthStatus)}
            className="rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-2 text-xs text-[#14171F] focus:border-[#2563EB] focus:outline-none dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5]"
          >
            <option value="all">Integridad: Todas</option>
            <option value="dañada">Con copia Dañada</option>
            <option value="sospechosa">Con copia Sospechosa</option>
            <option value="sana">Con copia Sana</option>
          </select>
        </div>
      </div>

      {/* Dense Data Table */}
      <div className="overflow-x-auto rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]">
        <table className="w-full min-w-[980px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#E2E5EC] bg-[#F6F7F9] text-[11px] font-semibold text-[#5A6270] dark:border-[#282B33] dark:bg-[#16181C] dark:text-[#9BA1AE]">
              <th className="px-4 py-3">Vista</th>
              <th className="px-3 py-3">Archivo LAB</th>
              <th className="px-3 py-3">Archivo MI</th>
              <th className="px-3 py-3">Coincidencia</th>
              <th className="px-3 py-3 text-right">Resolución (LAB / MI)</th>
              <th className="px-3 py-3 text-right">Peso (LAB / MI)</th>
              <th className="px-3 py-3">Diagnóstico y decisión</th>
              <th className="px-4 py-3 text-right">Acción</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E2E5EC] dark:divide-[#262930]">
            {filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={8}
                  className="px-6 py-10 text-center text-sm text-[#5A6270] dark:text-[#9BA1AE]"
                >
                  No hay fotografías que coincidan con el filtro actual.
                </td>
              </tr>
            ) : (
              filtered.map((g) => {
                const thumb = g.mi?.thumbnailUrl ?? g.lab?.thumbnailUrl ?? null;
                const isBusy = busyGroupId === g.id;
                return (
                  <tr
                    key={g.id}
                    className="transition-colors hover:bg-[#F6F7F9] dark:hover:bg-[#20232A]"
                  >
                    {/* Thumbnail */}
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => onInspectGroup(g.id)}
                        className="block h-10 w-14 overflow-hidden rounded border border-[#E2E5EC] bg-[#181A1F] dark:border-[#2E323C]"
                        title="Abrir comparador detallado"
                      >
                        {thumb ? (
                          <img
                            src={thumb}
                            alt={g.lab?.name ?? g.mi?.name ?? g.id}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="flex h-full w-full items-center justify-center font-mono text-[10px] text-[#9BA1AE]">
                            N/A
                          </span>
                        )}
                      </button>
                    </td>

                    {/* LAB */}
                    <td className="max-w-[220px] px-3 py-2.5">
                      {g.lab ? (
                        <div className="space-y-0.5">
                          <p
                            className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]"
                            title={g.lab.relativePath}
                          >
                            {g.lab.relativePath}
                          </p>
                          <p className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                            <span className={`font-semibold ${healthColor(g.lab.health)}`}>
                              {formatHealthLabel(g.lab.health)}
                            </span>
                            {' · '}
                            {g.lab.format}
                            {g.lab.bandAnalysis?.hasSuspiciousBand &&
                              ` · Banda ${g.lab.bandAnalysis.largestContiguousPercent}%`}
                          </p>
                        </div>
                      ) : (
                        <span className="text-[#8A92A0] dark:text-[#6B7280]">—</span>
                      )}
                    </td>

                    {/* MI */}
                    <td className="max-w-[220px] px-3 py-2.5">
                      {g.mi ? (
                        <div className="space-y-0.5">
                          <p
                            className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]"
                            title={g.mi.relativePath}
                          >
                            {g.mi.relativePath}
                          </p>
                          <p className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                            <span className={`font-semibold ${healthColor(g.mi.health)}`}>
                              {formatHealthLabel(g.mi.health)}
                            </span>
                            {' · '}
                            {g.mi.format}
                          </p>
                        </div>
                      ) : (
                        <span className="text-[#8A92A0] dark:text-[#6B7280]">—</span>
                      )}
                    </td>

                    {/* Match method */}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <p className="font-medium text-[#14171F] dark:text-[#E2E6EE]">
                        {formatMatchMethodLabel(g.matchMethod)}
                      </p>
                      {g.hammingDistance !== null && (
                        <p className="font-mono text-[11px] text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
                          Δ {g.hammingDistance} bits
                        </p>
                      )}
                    </td>

                    {/* Resolutions */}
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#14171F] dark:text-[#E2E6EE]">
                      <div>{g.lab ? formatResolutionCompact(g.lab.width, g.lab.height) : '—'}</div>
                      <div className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                        {g.mi ? formatResolutionCompact(g.mi.width, g.mi.height) : '—'}
                      </div>
                    </td>

                    {/* File sizes */}
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#14171F] dark:text-[#E2E6EE]">
                      <div>{g.lab ? formatBytes(g.lab.size) : '—'}</div>
                      <div className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                        {g.mi ? formatBytes(g.mi.size) : '—'}
                      </div>
                    </td>

                    {/* Alert & Decision */}
                    <td className="max-w-[240px] px-3 py-2.5">
                      <p className="font-medium text-[#14171F] dark:text-[#F1F3F5]">
                        {formatAlertLabel(g.alertKind)}
                      </p>
                      <p className="truncate text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                        {formatDecisionLabel(g.decision)}
                        {g.decisionNote ? ` · ${g.decisionNote}` : ''}
                      </p>
                    </td>

                    {/* Actions */}
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {g.alertKind === 'only_mi' && g.decision !== 'imported_to_lab' && (
                          <button
                            type="button"
                            disabled={isBusy || isBatchImporting}
                            onClick={() => void onImportSingleMi(g)}
                            className="rounded-md bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                          >
                            Traer a LAB
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onInspectGroup(g.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#E2E5EC] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#ECEFF4] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#2A2E38]"
                        >
                          <Eye className="h-3 w-3" />
                          {g.requiresDecision && g.decision === 'pending' ? 'Decidir' : 'Ver'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
