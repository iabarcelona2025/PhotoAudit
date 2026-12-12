import { getExtension, joinSafePath } from './fsAdapter';
import {
  AuditLogEntry,
  ComparisonGroup,
  DecisionAction,
  DecisionStatus,
  DirectoryAdapter,
  IMPORT_FROM_MI_DIR,
  OperationMode,
  QUARANTINE_LAB_DIR,
  QUARANTINE_MI_DIR,
} from './types';

function makeLogId(): string {
  return `LOG-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Generates a collision-free relative path inside the target adapter so existing
 * quarantined or imported files are NEVER silently overwritten.
 */
async function resolveUniquePath(
  adapter: DirectoryAdapter,
  desiredPath: string
): Promise<string> {
  const clean = joinSafePath(desiredPath);
  if (!(await adapter.exists(clean))) {
    return clean;
  }

  const slashIdx = clean.lastIndexOf('/');
  const dir = slashIdx >= 0 ? clean.slice(0, slashIdx) : '';
  const file = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
  const dotIdx = file.lastIndexOf('.');
  const stem = dotIdx > 0 ? file.slice(0, dotIdx) : file;
  const ext = dotIdx > 0 ? file.slice(dotIdx) : '';

  for (let n = 2; n < 10_000; n++) {
    const candidateFile = `${stem}__${n}${ext}`;
    const candidate = dir ? `${dir}/${candidateFile}` : candidateFile;
    if (!(await adapter.exists(candidate))) {
      return candidate;
    }
  }
  throw new Error(`No se pudo asignar un nombre único para "${desiredPath}".`);
}

async function copyAndVerify(
  sourceAdapter: DirectoryAdapter,
  sourcePath: string,
  targetAdapter: DirectoryAdapter,
  targetPath: string
): Promise<{ bytes: number; resolvedTarget: string }> {
  const buffer = await sourceAdapter.readFileBuffer(sourcePath);
  const resolvedTarget = await resolveUniquePath(targetAdapter, targetPath);
  await targetAdapter.writeFileBuffer(resolvedTarget, buffer);
  const writtenSize = await targetAdapter.getFileSize(resolvedTarget);
  if (writtenSize !== buffer.byteLength) {
    throw new Error(
      `Verificación de integridad fallida al escribir "${resolvedTarget}" (${writtenSize} B vs ${buffer.byteLength} B).`
    );
  }
  return { bytes: buffer.byteLength, resolvedTarget };
}

export interface DecisionExecutionResult {
  newDecision: DecisionStatus;
  decisionNote: string;
  logs: AuditLogEntry[];
}

/**
 * Executes a user decision on a comparison pair while strictly enforcing:
 * - NEVER delete any LAB file without first copying & verifying it inside LAB/_cuarentena_LAB/
 * - In 'copiar' mode, NEVER touch MI
 * - In 'mover' mode, move discarded/used MI files into MI/_cuarentena_MI/ after verification
 */
export async function executeGroupDecision(
  group: ComparisonGroup,
  action: DecisionAction,
  mode: OperationMode,
  labAdapter: DirectoryAdapter,
  miAdapter: DirectoryAdapter
): Promise<DecisionExecutionResult> {
  const now = new Date().toISOString();
  const logs: AuditLogEntry[] = [];

  if (action === 'skip') {
    logs.push({
      id: makeLogId(),
      timestamp: now,
      action: 'skip',
      summary: `Caso ${group.id} saltado para revisión posterior`,
      sourcePath: group.lab?.relativePath ?? group.mi?.relativePath,
      status: 'ok',
    });
    return {
      newDecision: 'skipped',
      decisionNote: 'Pospuesta para revisión posterior',
      logs,
    };
  }

  if (action === 'untouched') {
    logs.push({
      id: makeLogId(),
      timestamp: now,
      action: 'untouched',
      summary: `Caso ${group.id} cerrado sin modificar LAB ni MI`,
      sourcePath: group.lab?.relativePath,
      targetPath: group.mi?.relativePath,
      status: 'ok',
    });
    return {
      newDecision: 'untouched',
      decisionNote: 'Ambas carpetas permanecen sin cambios',
      logs,
    };
  }

  if (action === 'keep_lab') {
    if (mode === 'mover' && group.mi) {
      const miQuarantineTarget = joinSafePath(QUARANTINE_MI_DIR, group.mi.relativePath);
      const { bytes, resolvedTarget } = await copyAndVerify(
        miAdapter,
        group.mi.relativePath,
        miAdapter,
        miQuarantineTarget
      );
      await miAdapter.deleteFile(group.mi.relativePath);
      logs.push({
        id: makeLogId(),
        timestamp: now,
        action: 'quarantine_mi',
        summary: `LAB mantenida · descarte de MI movido a cuarentena`,
        sourcePath: `MI/${group.mi.relativePath}`,
        targetPath: `MI/${resolvedTarget}`,
        bytes,
        status: 'ok',
      });
      return {
        newDecision: 'kept_lab',
        decisionNote: `LAB intacta · copia MI apartada a MI/${resolvedTarget}`,
        logs,
      };
    }

    logs.push({
      id: makeLogId(),
      timestamp: now,
      action: 'keep_lab',
      summary: `LAB mantenida (modo Copiar: MI no se modifica)`,
      sourcePath: group.lab ? `LAB/${group.lab.relativePath}` : undefined,
      status: 'ok',
    });
    return {
      newDecision: 'kept_lab',
      decisionNote: 'LAB mantenida · MI intacta (modo Copiar)',
      logs,
    };
  }

  // action === 'replace_lab'
  if (!group.lab || !group.mi) {
    throw new Error('Se requieren ambas copias (LAB y MI) para sustituir LAB.');
  }

  // Step 1: Move LAB copy safely to LAB/_cuarentena_LAB/ (copy + verify size first!)
  const labQuarantineDesired = joinSafePath(QUARANTINE_LAB_DIR, group.lab.relativePath);
  const { bytes: labBytes, resolvedTarget: labQuarantinePath } = await copyAndVerify(
    labAdapter,
    group.lab.relativePath,
    labAdapter,
    labQuarantineDesired
  );

  logs.push({
    id: makeLogId(),
    timestamp: now,
    action: 'quarantine_lab',
    summary: `Copia original de LAB respaldada en cuarentena antes de sustituir`,
    sourcePath: `LAB/${group.lab.relativePath}`,
    targetPath: `LAB/${labQuarantinePath}`,
    bytes: labBytes,
    status: 'ok',
  });

  // Step 2: Read MI good file and write into LAB target location
  const miBuffer = await miAdapter.readFileBuffer(group.mi.relativePath);
  const labExt = getExtension(group.lab.name);
  const miExt = getExtension(group.mi.name);

  let finalLabPath = joinSafePath(group.lab.relativePath);
  const extChanged = labExt !== miExt && miExt.length > 0;

  if (extChanged) {
    const dotIdx = finalLabPath.lastIndexOf('.');
    const base = dotIdx > 0 ? finalLabPath.slice(0, dotIdx) : finalLabPath;
    finalLabPath = await resolveUniquePath(labAdapter, `${base}.${miExt}`);
  }

  await labAdapter.writeFileBuffer(finalLabPath, miBuffer);
  const writtenLabSize = await labAdapter.getFileSize(finalLabPath);
  if (writtenLabSize !== miBuffer.byteLength) {
    throw new Error(
      `Error verificando la sustitución en LAB/${finalLabPath}. El original sigue intacto en LAB/${labQuarantinePath}.`
    );
  }

  // If extension changed, remove the old filename from its original slot ONLY AFTER
  // both LAB/_cuarentena_LAB/ backup AND the new file in LAB are byte-verified.
  if (extChanged && finalLabPath !== joinSafePath(group.lab.relativePath)) {
    await labAdapter.deleteFile(group.lab.relativePath);
  }

  logs.push({
    id: makeLogId(),
    timestamp: now,
    action: 'replace_lab',
    summary: `LAB sustituida con copia buena de MI`,
    sourcePath: `MI/${group.mi.relativePath}`,
    targetPath: `LAB/${finalLabPath}`,
    bytes: miBuffer.byteLength,
    status: 'ok',
  });

  let note = `Original movido a LAB/${labQuarantinePath} · sustituido desde MI`;

  // Step 3: In Mover mode, quarantine MI copy to MI/_cuarentena_MI/
  if (mode === 'mover') {
    const miQuarantineDesired = joinSafePath(QUARANTINE_MI_DIR, group.mi.relativePath);
    const { bytes: miQBytes, resolvedTarget: miQPath } = await copyAndVerify(
      miAdapter,
      group.mi.relativePath,
      miAdapter,
      miQuarantineDesired
    );
    await miAdapter.deleteFile(group.mi.relativePath);
    logs.push({
      id: makeLogId(),
      timestamp: now,
      action: 'quarantine_mi',
      summary: `Copia usada de MI movida a cuarentena MI (modo Mover)`,
      sourcePath: `MI/${group.mi.relativePath}`,
      targetPath: `MI/${miQPath}`,
      bytes: miQBytes,
      status: 'ok',
    });
    note += ` · MI apartada a MI/${miQPath}`;
  }

  return {
    newDecision: 'replaced_lab',
    decisionNote: note,
    logs,
  };
}

/**
 * Brings an MI-only photo into LAB/_desde_MI/<mi.relativePath> preserving subfolders.
 */
export async function importMiOnlyToLab(
  group: ComparisonGroup,
  mode: OperationMode,
  labAdapter: DirectoryAdapter,
  miAdapter: DirectoryAdapter
): Promise<DecisionExecutionResult> {
  if (!group.mi) {
    throw new Error('Este registro no contiene archivo en MI.');
  }

  const now = new Date().toISOString();
  const logs: AuditLogEntry[] = [];
  const desiredDest = joinSafePath(IMPORT_FROM_MI_DIR, group.mi.relativePath);

  const { bytes, resolvedTarget } = await copyAndVerify(
    miAdapter,
    group.mi.relativePath,
    labAdapter,
    desiredDest
  );

  logs.push({
    id: makeLogId(),
    timestamp: now,
    action: 'import_mi_to_lab',
    summary: `Foto exclusiva de MI traída a LAB preservando subcarpetas`,
    sourcePath: `MI/${group.mi.relativePath}`,
    targetPath: `LAB/${resolvedTarget}`,
    bytes,
    status: 'ok',
  });

  let note = `Copiada a LAB/${resolvedTarget}`;

  if (mode === 'mover') {
    const miQuarantineDesired = joinSafePath(QUARANTINE_MI_DIR, group.mi.relativePath);
    const { bytes: qBytes, resolvedTarget: qPath } = await copyAndVerify(
      miAdapter,
      group.mi.relativePath,
      miAdapter,
      miQuarantineDesired
    );
    await miAdapter.deleteFile(group.mi.relativePath);
    logs.push({
      id: makeLogId(),
      timestamp: now,
      action: 'quarantine_mi',
      summary: `Original de MI apartado a cuarentena tras importarlo a LAB`,
      sourcePath: `MI/${group.mi.relativePath}`,
      targetPath: `MI/${qPath}`,
      bytes: qBytes,
      status: 'ok',
    });
    note += ` · MI movida a MI/${qPath}`;
  }

  return {
    newDecision: 'imported_to_lab',
    decisionNote: note,
    logs,
  };
}
