import { useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import { EtaConfidence, formatRemainingCountdown } from '../engine/scanEta';
import { ScanProgress } from '../engine/types';

interface ScanCountdownProps {
  phase: ScanProgress['phase'];
  etaFinishAtMs?: number | null;
  etaConfidence?: EtaConfidence;
  current?: number;
  total?: number;
  scopeLabel?: string;
}

export function ScanCountdown({
  phase,
  etaFinishAtMs,
  etaConfidence,
  current,
  total,
  scopeLabel,
}: ScanCountdownProps) {
  const [displayRemainingMs, setDisplayRemainingMs] = useState<number | null>(null);
  const displayedRef = useRef<number | null>(null);
  const lastTickRef = useRef<number>(Date.now());
  const targetFinishRef = useRef<number | null>(etaFinishAtMs ?? null);

  targetFinishRef.current = etaFinishAtMs ?? null;

  useEffect(() => {
    if (phase !== 'analyzing' && phase !== 'listing') {
      displayedRef.current = null;
      setDisplayRemainingMs(null);
      return;
    }

    if (phase === 'listing' || etaFinishAtMs == null) {
      displayedRef.current = null;
      setDisplayRemainingMs(null);
      return;
    }

    lastTickRef.current = Date.now();

    const stepClock = () => {
      const now = Date.now();
      const dt = Math.max(0, Math.min(1_000, now - lastTickRef.current));
      lastTickRef.current = now;

      const finishAt = targetFinishRef.current;
      if (finishAt == null) {
        displayedRef.current = null;
        setDisplayRemainingMs(null);
        return;
      }

      const targetRem = Math.max(0, finishAt - now);

      if (displayedRef.current === null) {
        displayedRef.current = targetRem;
        setDisplayRemainingMs(targetRem);
        return;
      }

      // Advance displayed countdown naturally by wall-clock dt
      const projected = Math.max(0, displayedRef.current - dt);
      const diff = targetRem - projected;

      let nextVal: number;
      if (diff > 0 && diff < 950) {
        // Hysteresis deadband: suppress tiny sub-second upward bounces (e.g. 14 s -> 15 s -> 14 s)
        nextVal = projected;
      } else if (Math.abs(diff) > 6_000) {
        // Large genuine shift (e.g. entered a folder of huge RAWs): slew smoothly without snapping
        nextVal = projected + diff * 0.35;
      } else {
        // Gentle pull toward the calibrated model target
        nextVal = projected + diff * 0.28;
      }

      const clamped = Math.max(0, nextVal);
      displayedRef.current = clamped;
      setDisplayRemainingMs(clamped);
    };

    stepClock();
    const id = window.setInterval(stepClock, 250);
    return () => window.clearInterval(id);
  }, [phase, etaFinishAtMs == null]);

  const remainingFiles =
    typeof total === 'number' && typeof current === 'number' && total > 0
      ? Math.max(0, total - current)
      : null;

  let label: string;
  if (phase === 'listing') {
    label = 'Preparando archivos…';
  } else if (etaFinishAtMs == null || displayRemainingMs === null || etaConfidence === 'warming') {
    label = 'Calibrando tiempo…';
  } else {
    const core = formatRemainingCountdown(displayRemainingMs, {
      approximate: etaConfidence === 'estimating',
      remainingFiles,
    });
    label = scopeLabel ? `${scopeLabel} · ${core}` : core;
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/25 bg-[#2563EB]/[0.07] px-2.5 py-1.5 font-mono text-xs font-semibold text-[#1D4ED8] tabular-nums whitespace-nowrap dark:border-[#3B82F6]/30 dark:bg-[#2563EB]/15 dark:text-[#93C5FD]"
      title={
        scopeLabel
          ? `Tiempo estimado restante para ${scopeLabel.toLowerCase()} (ajustado al tamaño y tipo de cada archivo)`
          : 'Tiempo estimado restante ajustado al tamaño y tipo de cada foto'
      }
    >
      <Clock className="h-3.5 w-3.5 shrink-0" />
      {label}
    </span>
  );
}
