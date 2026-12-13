/**
 * Regla de versionado de PicReplant (X.Y.Z):
 * - 20 cambios en la tercera cifra: 1.2.0 -> 1.2.1 -> ... -> 1.2.20
 * - Tras llegar al vigésimo (X.Y.20), el siguiente suma 1 en la segunda cifra y pone 0 en la tercera: X.(Y+1).0
 * - Repetir en cada ciclo: 1.3.1 -> ... -> 1.3.20 -> 1.4.0
 */
export const APP_VERSION = '1.2.17';

export function nextAppVersion(current: string = APP_VERSION): string {
  const [majorRaw = 1, minorRaw = 0, patchRaw = 0] = current
    .replace(/^v/i, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);

  if (patchRaw >= 20) {
    return `${majorRaw}.${minorRaw + 1}.0`;
  }
  return `${majorRaw}.${minorRaw}.${patchRaw + 1}`;
}
