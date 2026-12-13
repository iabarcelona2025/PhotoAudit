import { PhotoFileRecord } from '../engine/types';

interface RowProfileChartProps {
  primary: PhotoFileRecord | null;
  secondary?: PhotoFileRecord | null;
}

export function RowProfileChart({ primary, secondary }: RowProfileChartProps) {
  const pProfile = primary?.bandAnalysis?.profile ?? [];
  const sProfile = secondary?.bandAnalysis?.profile ?? [];
  if (pProfile.length === 0 && sProfile.length === 0) return null;

  const w = 360;
  const h = 104;
  const maxStd = 75;

  const buildPath = (profile: typeof pProfile) => {
    if (profile.length === 0) return '';
    return profile
      .map((pt, idx) => {
        const x = (idx / Math.max(1, profile.length - 1)) * w;
        const clamped = Math.min(maxStd, pt.stdDev);
        const y = h - (clamped / maxStd) * (h - 14) - 6;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[#14171F] dark:text-[#F1F3F5]">
          Perfil horizontal de detalle (0 % arriba → 100 % abajo)
        </span>
        <span className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
          Varianza ≈ 0 en tono gris indica franja gris (ignora negro)
        </span>
      </div>

      <div className="overflow-hidden rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3 dark:border-[#282B33] dark:bg-[#121316]">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="h-24 w-full"
          role="img"
          aria-label="Gráfico de varianza horizontal por filas para detectar franjas grises"
        >
          {pProfile.map((pt, idx) => {
            if (!pt.isFlatBand) return null;
            const binW = w / Math.max(1, pProfile.length);
            return (
              <rect
                key={`flat-${idx}`}
                x={idx * binW}
                y={0}
                width={binW + 0.8}
                height={h}
                fill="rgba(220, 38, 38, 0.2)"
              />
            );
          })}

          <line x1={0} y1={h - 6} x2={w} y2={h - 6} stroke="currentColor" strokeOpacity={0.14} />
          <line
            x1={0}
            y1={h / 2}
            x2={w}
            y2={h / 2}
            stroke="currentColor"
            strokeOpacity={0.08}
            strokeDasharray="3 3"
          />

          {sProfile.length > 0 && (
            <path
              d={buildPath(sProfile)}
              fill="none"
              stroke="#2563EB"
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
          )}

          {pProfile.length > 0 && (
            <path
              d={buildPath(pProfile)}
              fill="none"
              stroke="#F59E0B"
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
          )}
        </svg>

        <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-[#F59E0B]" />
            Dispositivo 1
          </span>
          {sProfile.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 bg-[#2563EB]" />
              Repuesto sano (Dispositivo 2)
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-3 bg-[#DC2626]/30" />
            Franja gris detectada
          </span>
        </div>
      </div>
    </div>
  );
}
