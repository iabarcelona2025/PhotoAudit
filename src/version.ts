/**
 * Regla de versionado de PhotoAudit (X.Y.Z):
 * - 10 cambios en la tercera cifra: 1.0.0 -> 1.0.1 -> ... -> 1.0.10
 * - Tras llegar al décimo (1.0.10), el siguiente suma 1 en la segunda cifra y pone 0 en la tercera: 1.1.0
 * - Repetir en cada ciclo: 1.1.1 -> ... -> 1.1.10 -> 1.2.0
 */
export const APP_VERSION = '1.0.10';

export function nextAppVersion(current: string = APP_VERSION): string {
  const [majorRaw = 1, minorRaw = 0, patchRaw = 0] = current
    .replace(/^v/i, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);

  if (patchRaw >= 10) {
    return `${majorRaw}.${minorRaw + 1}.0`;
  }
  return `${majorRaw}.${minorRaw}.${patchRaw + 1}`;
}
