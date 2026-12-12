import {
  ComparisonGroup,
  GroupAlertKind,
  LocalForensicOpinion,
  MatchMethod,
  PhotoFileRecord,
  ScanConfig,
} from './types';

export function hammingDistanceHex64(a: string | null, b: string | null): number {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let xor = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist++;
  }
  return dist;
}

function normalizeBaseName(filename: string): string {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  return stem
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '_')
    .trim();
}

function isPossibleLabThumbnail(
  lab: PhotoFileRecord,
  mi: PhotoFileRecord,
  config: ScanConfig
): boolean {
  if (lab.health !== 'sana' || mi.health !== 'sana') return false;
  const labPixels = lab.width * lab.height;
  const miPixels = mi.width * mi.height;

  // Higher resolution in MI
  if (labPixels > 0 && miPixels > 0 && miPixels >= labPixels * config.thumbnailResolutionRatio) {
    return true;
  }
  // Noticeably larger file size in MI (at least +20 KB and >= configured ratio)
  if (lab.size > 0 && mi.size - lab.size >= 20_480 && mi.size >= lab.size * config.thumbnailSizeRatio) {
    return true;
  }
  return false;
}

function classifyPair(
  lab: PhotoFileRecord,
  mi: PhotoFileRecord,
  matchMethod: MatchMethod,
  config: ScanConfig
): { alertKind: GroupAlertKind; alertSummary: string; requiresDecision: boolean } {
  if (lab.health === 'dañada' && mi.health === 'sana') {
    return {
      alertKind: 'lab_corrupt_mi_healthy',
      alertSummary: 'LAB dañada y MI sana — se recomienda sustituir LAB',
      requiresDecision: true,
    };
  }

  if (lab.health === 'sospechosa' && mi.health === 'sana') {
    return {
      alertKind: 'lab_suspect_mi_healthy',
      alertSummary: 'LAB sospechosa (franja plana o aviso) y MI sana — revisar',
      requiresDecision: true,
    };
  }

  if (isPossibleLabThumbnail(lab, mi, config)) {
    const labPx = lab.width * lab.height;
    const miPx = mi.width * mi.height;
    const resHigher = labPx > 0 && miPx > labPx * config.thumbnailResolutionRatio;
    return {
      alertKind: 'possible_lab_thumbnail',
      alertSummary: resHigher
        ? `Posible miniatura en LAB (${lab.width}×${lab.height} frente a ${mi.width}×${mi.height} en MI)`
        : 'LAB sana pero MI pesa notablemente más (posible versión recomprimida en LAB)',
      requiresDecision: true,
    };
  }

  if (lab.health !== 'sana' || mi.health !== 'sana') {
    return {
      alertKind: 'both_issues',
      alertSummary:
        lab.health !== 'sana' && mi.health !== 'sana'
          ? 'Ambas copias presentan avisos o daños'
          : 'LAB sana frente a copia MI con incidencias',
      requiresDecision: false,
    };
  }

  if (matchMethod === 'sha256') {
    return {
      alertKind: 'both_healthy_exact',
      alertSummary: 'Copias idénticas y sanas (SHA-256 exacto)',
      requiresDecision: false,
    };
  }

  return {
    alertKind: 'both_healthy_similar',
    alertSummary: 'Ambas copias sanas y visualmente equivalentes',
    requiresDecision: false,
  };
}

/**
 * Cascading matching engine:
 * 1. Exact SHA-256
 * 2. Perceptual full dHash (64-bit)
 * 3. Top-half dHash + identical dimensions (specifically rescues truncated/gray-banded LAB photos)
 * 4. Optional normalized filename match
 */
export function matchLabAndMiPhotos(
  labFiles: PhotoFileRecord[],
  miFiles: PhotoFileRecord[],
  config: ScanConfig
): ComparisonGroup[] {
  const groups: ComparisonGroup[] = [];
  const usedLab = new Set<string>();
  const usedMi = new Set<string>();
  let seq = 1;

  const nextId = () => `G-${String(seq++).padStart(4, '0')}`;

  // Index MI by SHA-256
  const miBySha = new Map<string, PhotoFileRecord[]>();
  for (const mi of miFiles) {
    const list = miBySha.get(mi.sha256) ?? [];
    list.push(mi);
    miBySha.set(mi.sha256, list);
  }

  // Pass 1: Exact SHA-256
  for (const lab of labFiles) {
    const candidates = miBySha.get(lab.sha256);
    if (!candidates) continue;
    const available = candidates.find((c) => !usedMi.has(c.id));
    if (!available) continue;

    usedLab.add(lab.id);
    usedMi.add(available.id);
    const { alertKind, alertSummary, requiresDecision } = classifyPair(
      lab,
      available,
      'sha256',
      config
    );
    groups.push({
      id: nextId(),
      lab,
      mi: available,
      matchMethod: 'sha256',
      hammingDistance: 0,
      alertKind,
      alertSummary,
      requiresDecision,
      decision: requiresDecision ? 'pending' : 'none',
    });
  }

  const remainingLab = () => labFiles.filter((f) => !usedLab.has(f.id));
  const remainingMi = () => miFiles.filter((f) => !usedMi.has(f.id));

  // Pass 2: Full perceptual dHash (prefer healthy MI when multiple candidates match)
  const miPool2 = remainingMi();
  for (const lab of remainingLab()) {
    if (!lab.dHash) continue;
    let bestMi: PhotoFileRecord | null = null;
    let bestDist = config.maxDHashDistance + 1;

    for (const mi of miPool2) {
      if (usedMi.has(mi.id) || !mi.dHash) continue;
      const dist = hammingDistanceHex64(lab.dHash, mi.dHash);
      if (dist <= config.maxDHashDistance) {
        const betterHealth =
          bestMi && mi.health === 'sana' && bestMi.health !== 'sana' && dist <= bestDist + 2;
        if (dist < bestDist || betterHealth) {
          bestDist = dist;
          bestMi = mi;
        }
      }
    }

    if (bestMi) {
      usedLab.add(lab.id);
      usedMi.add(bestMi.id);
      const { alertKind, alertSummary, requiresDecision } = classifyPair(
        lab,
        bestMi,
        'dhash',
        config
      );
      groups.push({
        id: nextId(),
        lab,
        mi: bestMi,
        matchMethod: 'dhash',
        hammingDistance: bestDist,
        alertKind,
        alertSummary,
        requiresDecision,
        decision: requiresDecision ? 'pending' : 'none',
      });
    }
  }

  // Pass 3: Top-half dHash + identical dimensions (specifically rescues truncated or lower-half gray-banded photos)
  const miPool3 = remainingMi();
  for (const lab of remainingLab()) {
    if (!lab.dHashTop || lab.width === 0 || lab.height === 0) continue;
    let bestMi: PhotoFileRecord | null = null;
    let bestDist = config.maxTopDHashDistance + 1;

    for (const mi of miPool3) {
      if (usedMi.has(mi.id) || !mi.dHashTop) continue;
      // Strict same dimensions rule for top-half match
      if (mi.width !== lab.width || mi.height !== lab.height) continue;

      const dist = hammingDistanceHex64(lab.dHashTop, mi.dHashTop);
      if (dist <= config.maxTopDHashDistance && dist < bestDist) {
        bestDist = dist;
        bestMi = mi;
      }
    }

    if (bestMi) {
      usedLab.add(lab.id);
      usedMi.add(bestMi.id);
      const { alertKind, alertSummary, requiresDecision } = classifyPair(
        lab,
        bestMi,
        'dhash_top',
        config
      );
      groups.push({
        id: nextId(),
        lab,
        mi: bestMi,
        matchMethod: 'dhash_top',
        hammingDistance: bestDist,
        alertKind,
        alertSummary,
        requiresDecision,
        decision: requiresDecision ? 'pending' : 'none',
      });
    }
  }

  // Pass 4: Optional normalized filename matching
  if (config.matchByFilename) {
    const miByName = new Map<string, PhotoFileRecord[]>();
    for (const mi of remainingMi()) {
      const key = normalizeBaseName(mi.name);
      const list = miByName.get(key) ?? [];
      list.push(mi);
      miByName.set(key, list);
    }

    for (const lab of remainingLab()) {
      const key = normalizeBaseName(lab.name);
      const candidates = miByName.get(key);
      if (!candidates) continue;
      const available = candidates.find((c) => !usedMi.has(c.id));
      if (!available) continue;

      usedLab.add(lab.id);
      usedMi.add(available.id);
      const dist =
        lab.dHash && available.dHash ? hammingDistanceHex64(lab.dHash, available.dHash) : null;
      const { alertKind, alertSummary, requiresDecision } = classifyPair(
        lab,
        available,
        'filename',
        config
      );
      groups.push({
        id: nextId(),
        lab,
        mi: available,
        matchMethod: 'filename',
        hammingDistance: dist,
        alertKind,
        alertSummary,
        requiresDecision,
        decision: requiresDecision ? 'pending' : 'none',
      });
    }
  }

  // Remaining unmatched LAB files
  for (const lab of remainingLab()) {
    groups.push({
      id: nextId(),
      lab,
      mi: null,
      matchMethod: 'only_lab',
      hammingDistance: null,
      alertKind: 'only_lab',
      alertSummary:
        lab.health === 'sana'
          ? 'Presente únicamente en LAB (sana)'
          : `Presente únicamente en LAB (${lab.health})`,
      requiresDecision: false,
      decision: 'none',
    });
  }

  // Remaining unmatched MI files
  for (const mi of remainingMi()) {
    groups.push({
      id: nextId(),
      lab: null,
      mi,
      matchMethod: 'only_mi',
      hammingDistance: null,
      alertKind: 'only_mi',
      alertSummary:
        mi.health === 'sana'
          ? 'Solo existe en MI — disponible para traer a LAB/_desde_MI/'
          : `Solo existe en MI (${mi.health})`,
      requiresDecision: false,
      decision: 'none',
    });
  }

  // Sort so items requiring decision appear first in priority order
  const priority: Record<GroupAlertKind, number> = {
    lab_corrupt_mi_healthy: 1,
    lab_suspect_mi_healthy: 2,
    possible_lab_thumbnail: 3,
    both_issues: 4,
    only_mi: 5,
    both_healthy_similar: 6,
    both_healthy_exact: 7,
    only_lab: 8,
  };

  groups.sort((a, b) => {
    const pa = priority[a.alertKind];
    const pb = priority[b.alertKind];
    if (pa !== pb) return pa - pb;
    const nameA = a.lab?.relativePath ?? a.mi?.relativePath ?? '';
    const nameB = b.lab?.relativePath ?? b.mi?.relativePath ?? '';
    return nameA.localeCompare(nameB, 'es');
  });

  return groups;
}

/**
 * Purely local, zero-API-key forensic decision advisor.
 * Synthesizes binary markers, horizontal flat-band metrics, pixel counts,
 * and compression density (KB/MP) into a clear Spanish recommendation.
 */
export function computeLocalForensicOpinion(group: ComparisonGroup): LocalForensicOpinion | null {
  const { lab, mi } = group;
  if (!lab || !mi) return null;

  const labMp = lab.width > 0 && lab.height > 0 ? (lab.width * lab.height) / 1_000_000 : null;
  const miMp = mi.width > 0 && mi.height > 0 ? (mi.width * mi.height) / 1_000_000 : null;
  const labBytesPerMp = labMp && labMp > 0 ? Math.round(lab.size / labMp) : null;
  const miBytesPerMp = miMp && miMp > 0 ? Math.round(mi.size / miMp) : null;
  const resolutionRatio = labMp && miMp && labMp > 0 ? Math.round((miMp / labMp) * 100) / 100 : null;
  const sizeRatio = lab.size > 0 ? Math.round((mi.size / lab.size) * 100) / 100 : null;

  const reasons: string[] = [];

  if (lab.health === 'dañada' && mi.health === 'sana') {
    if (lab.eofMarkerOk === false) {
      reasons.push('El archivo de LAB carece de marcador de cierre válido (archivo truncado), mientras que MI cierra correctamente.');
    }
    if (!lab.decodesOk) {
      reasons.push('LAB falla al decodificar píxeles completos; MI decodifica íntegramente sin errores.');
    }
    if (group.matchMethod === 'dhash_top') {
      reasons.push(`La mitad superior coincide perceptualmente con MI (distancia ${group.hammingDistance}) y comparten las mismas dimensiones exactas.`);
    }
    reasons.push('Al sustituir, la copia actual de LAB se moverá primero a LAB/_cuarentena_LAB/ sin borrar nada.');
    return {
      recommendedAction: 'replace_lab',
      headline: 'Recomendación local: Sustituir LAB con MI buena',
      confidenceLabel: 'Alta certeza técnica',
      reasons,
      labBytesPerMp,
      miBytesPerMp,
      resolutionRatio,
      sizeRatio,
    };
  }

  if (lab.health === 'sospechosa' && mi.health === 'sana') {
    if (lab.bandAnalysis?.hasSuspiciousBand) {
      reasons.push(
        `LAB presenta una franja horizontal plana/gris continua del ${lab.bandAnalysis.largestContiguousPercent}% (entre ${lab.bandAnalysis.bandStartPercent}% y ${lab.bandAnalysis.bandEndPercent}% de altura), ausente en MI.`
      );
    }
    if (group.matchMethod === 'dhash_top') {
      reasons.push(`Emparejada por mitad superior (distancia dHash ${group.hammingDistance}) con idéntica resolución ${lab.width}×${lab.height} px.`);
    }
    reasons.push('MI supera todas las comprobaciones binarias y visuales sin franjas anómalas.');
    return {
      recommendedAction: 'replace_lab',
      headline: 'Recomendación local: Sustituir LAB con MI buena',
      confidenceLabel: 'Alta certeza técnica',
      reasons,
      labBytesPerMp,
      miBytesPerMp,
      resolutionRatio,
      sizeRatio,
    };
  }

  if (group.alertKind === 'possible_lab_thumbnail') {
    if (resolutionRatio && resolutionRatio >= 1.2) {
      reasons.push(
        `MI ofrece ${resolutionRatio.toFixed(2)}× más píxeles (${mi.width}×${mi.height} px frente a ${lab.width}×${lab.height} px en LAB), indicativo de que LAB recuperó una miniatura o vista previa.`
      );
    }
    if (sizeRatio && sizeRatio >= 1.35) {
      reasons.push(`El peso de MI es ${sizeRatio.toFixed(2)}× superior al de LAB, conservando mayor detalle y menos compresión.`);
    }
    reasons.push('Verifica visualmente que encuadre y contenido correspondan antes de sustituir.');
    return {
      recommendedAction: 'replace_lab',
      headline: 'Recomendación local: Sustituir miniatura de LAB con original de MI',
      confidenceLabel: 'Certeza media-alta · confirmar visualmente',
      reasons,
      labBytesPerMp,
      miBytesPerMp,
      resolutionRatio,
      sizeRatio,
    };
  }

  if (lab.health === 'sana' && mi.health === 'sana') {
    reasons.push('Ambas copias pasan la verificación binaria y visual sin defectos.');
    if (group.matchMethod === 'sha256') {
      reasons.push('Hash SHA-256 bit a bit idéntico; no es necesario reemplazar LAB.');
    } else if (resolutionRatio && resolutionRatio < 0.95) {
      reasons.push('LAB posee mayor resolución o densidad de datos que MI.');
    }
    return {
      recommendedAction: 'keep_lab',
      headline: 'Recomendación local: Mantener LAB',
      confidenceLabel: 'Copia LAB válida',
      reasons,
      labBytesPerMp,
      miBytesPerMp,
      resolutionRatio,
      sizeRatio,
    };
  }

  reasons.push('Revisa ambos archivos manualmente antes de decidir, ya que no hay una ventaja unívoca automática.');
  return {
    recommendedAction: 'untouched',
    headline: 'Recomendación local: Revisión manual / No tocar',
    confidenceLabel: 'Decisión manual sugerida',
    reasons,
    labBytesPerMp,
    miBytesPerMp,
    resolutionRatio,
    sizeRatio,
  };
}
