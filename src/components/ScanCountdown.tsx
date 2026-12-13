import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { formatRemainingCountdown } from '../engine/scanEta';
import { ScanProgress } from '../engine/types';

interface ScanCountdownProps {
  phase: ScanProgress['phase'];
  etaFinishAtMs?: number | null;
}

export function ScanCountdown({ phase, etaFinishAtMs }: ScanCountdownProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (phase !== 'analyzing' && phase !== 'listing') return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => window.clearInterval(id);
  }, [phase]);

  let label: string;
  if (phase === 'listing') {
    label = 'Preparando archivos…';
  } else if (etaFinishAtMs == null) {
    label = 'Calculando tiempo…';
  } else {
    label = formatRemainingCountdown(etaFinishAtMs - now);
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/25 bg-[#2563EB]/[0.07] px-2.5 py-1.5 font-mono text-xs font-semibold text-[#1D4ED8] tabular-nums whitespace-nowrap dark:border-[#3B82F6]/30 dark:bg-[#2563EB]/15 dark:text-[#93C5FD]"
      title="Tiempo estimado restante hasta finalizar el análisis"
    >
      <Clock className="h-3.5 w-3.5 shrink-0" />
      {label}
    </span>
  );
}
