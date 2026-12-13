import { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Cloud,
  FileSpreadsheet,
  FlaskConical,
  FolderCheck,
  FolderSearch,
  HardDrive,
  History,
  Layers,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import samplePhotoUrl from '../assets/images/guide_sample_photo_1797175274863.jpg';

interface UserGuideViewProps {
  onGoToStep1: () => void;
  onGoToStep2: () => void;
  onGoToSessions: () => void;
  onLoadSimulation: () => void;
}

type DefectExampleId = 'healthy' | 'gray_band' | 'thumbnail' | 'corrupt_raw';

interface DefectExample {
  id: DefectExampleId;
  tabLabel: string;
  fileName: string;
  statusLabel: string;
  statusTone: 'ok' | 'warn' | 'error';
  resolution: string;
  sizeLabel: string;
  summary: string;
  howDetected: string;
  whatPhotoAuditDoes: string;
}

const DEFECT_EXAMPLES: DefectExample[] = [
  {
    id: 'healthy',
    tabLabel: 'Foto sana',
    fileName: 'IMG_4821.JPG',
    statusLabel: 'Sana',
    statusTone: 'ok',
    resolution: '4032 × 3024 px',
    sizeLabel: '4,8 MB',
    summary:
      'La imagen decodifica por completo, conserva su cabecera y su marcador final (FF D9 en JPEG) y no presenta franjas planas ni degradación.',
    howDetected:
      'Se valida la firma binaria inicial, el fin de archivo, la entropía de filas horizontales y la resolución real.',
    whatPhotoAuditDoes:
      'Se marca en verde. En el Paso 2, este tipo de archivo sirve como candidato válido para reparar una copia dañada.',
  },
  {
    id: 'gray_band',
    tabLabel: 'Banda gris / cortada',
    fileName: 'IMG_4821.JPG',
    statusLabel: 'Dañada',
    statusTone: 'error',
    resolution: '4032 × 3024 px',
    sizeLabel: '2,1 MB (truncado)',
    summary:
      'Un fallo al copiar o un sector dañado cortó la segunda mitad del archivo: la parte superior se ve perfecta, pero la inferior aparece como una franja gris uniforme.',
    howDetected:
      'El analizador de perfil de filas detecta una zona continua de baja varianza (desviación casi cero) y la ausencia del marcador final FF D9.',
    whatPhotoAuditDoes:
      'Calcula una huella visual especial del tercio superior intacto para encontrar la foto completa en tus discos de respaldo aunque tenga otro nombre.',
  },
  {
    id: 'thumbnail',
    tabLabel: 'Miniatura suplantada',
    fileName: 'IMG_4821.JPG',
    statusLabel: 'Sospechosa',
    statusTone: 'warn',
    resolution: '320 × 240 px',
    sizeLabel: '18 KB',
    summary:
      'El archivo abre sin errores técnicos, pero en realidad es una miniatura diminuta y borrosa que sustituyó por error a la fotografía original.',
    howDetected:
      'El detector de miniaturas compara el lado mayor y el peso en KB contra los umbrales configurables del Paso 1.',
    whatPhotoAuditDoes:
      'La separa en la lista de sospechosas y en el Paso 2 solo propone copias sanas con una resolución claramente superior.',
  },
  {
    id: 'corrupt_raw',
    tabLabel: 'Cabecera / RAW corrupto',
    fileName: 'IMG_4821.CR2',
    statusLabel: 'Dañada',
    statusTone: 'error',
    resolution: '0 × 0 px (ilegible)',
    sizeLabel: '24,6 MB',
    summary:
      'Los primeros bytes están alterados o puestos a cero: el visor del sistema y el navegador no pueden mostrar ninguna imagen.',
    howDetected:
      'La firma binaria inicial no coincide con un contenedor JPEG/RAW-TIFF válido y no existe vista previa embebida decodificable.',
    whatPhotoAuditDoes:
      'Activa el rescate forense de 5 niveles: busca datos EXIF supervivientes, bloques binarios intactos, tamaño exacto en bytes y fecha del archivo.',
  },
];

const GUIDE_SECTIONS = [
  { id: 'guia-flujo', label: '1. Flujo general' },
  { id: 'guia-paso1', label: '2. Paso 1: Detección visual' },
  { id: 'guia-paso2', label: '3. Paso 2: Búsqueda y lotes' },
  { id: 'guia-paso3', label: '4. Paso 3: Sustitución segura' },
  { id: 'guia-sesiones', label: '5. Sesiones e histórico' },
  { id: 'guia-navegadores', label: '6. Navegadores y privacidad' },
];

export function UserGuideView({
  onGoToStep1,
  onGoToStep2,
  onGoToSessions,
  onLoadSimulation,
}: UserGuideViewProps) {
  const [selectedDefect, setSelectedDefect] = useState<DefectExampleId>('gray_band');
  const [simulatedReplaced, setSimulatedReplaced] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const activeDefect =
    DEFECT_EXAMPLES.find((d) => d.id === selectedDefect) ?? DEFECT_EXAMPLES[1];

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="mx-auto max-w-[1320px] px-4 py-8 sm:px-6">
      {/* Guide Hero */}
      <header className="border-b border-[#C1C9D6] pb-8 dark:border-[#262930]">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-3xl space-y-3">
            <p className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
              Manual ilustrado de PhotoAudit
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-[#14171F] text-balance dark:text-[#F1F3F5]">
              Cómo auditar tus carpetas y recuperar fotos dañadas paso a paso
            </h1>
            <p className="text-sm sm:text-[15px] leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
              Esta guía explica con ejemplos gráficos cómo localizar fotografías corruptas o
              truncadas, buscar automáticamente sus copias sanas en varios discos de respaldo y
              sustituirlas con seguridad sin subir jamás tus imágenes a internet.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onLoadSimulation}
              className="inline-flex items-center gap-2 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-4 py-2 text-xs font-semibold text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <FlaskConical className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
              Probar con simulación
            </button>
            <button
              type="button"
              onClick={onGoToStep1}
              className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8]"
            >
              Empezar en Paso 1
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Mobile / tablet quick section bar */}
        <nav
          aria-label="Índice rápido de la guía"
          className="mt-6 flex items-center gap-2 overflow-x-auto pb-1 lg:hidden"
        >
          {GUIDE_SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => scrollToSection(s.id)}
              className="rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#47505E] whitespace-nowrap shrink-0 hover:text-[#14171F] dark:border-[#262930] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
            >
              {s.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Main 2-column layout: sticky TOC sidebar + content */}
      <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
        {/* Sticky Left Navigation */}
        <aside className="hidden lg:block lg:col-span-3">
          <div className="sticky top-24 space-y-6">
            <div>
              <p className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                Contenido de la guía
              </p>
              <nav aria-label="Secciones de la guía" className="mt-3 flex flex-col gap-1">
                {GUIDE_SECTIONS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => scrollToSection(s.id)}
                    className="rounded-lg px-3 py-2 text-left text-xs font-medium text-[#47505E] transition-colors hover:bg-[#F5F8FC] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:bg-[#1A1C20] dark:hover:text-[#F1F3F5]"
                  >
                    {s.label}
                  </button>
                ))}
              </nav>
            </div>

            <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-4 dark:border-[#262930] dark:bg-[#1A1C20]">
              <p className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                ¿Primera vez aquí?
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                Usa la simulación integrada para practicar con carpetas ficticias dañadas antes de
                conectar tus discos reales.
              </p>
              <button
                type="button"
                onClick={onLoadSimulation}
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                Lanzar simulación
              </button>
            </div>
          </div>
        </aside>

        {/* Right Content Column */}
        <div className="space-y-14 lg:col-span-9">
          {/* ---------------------------------------------------------------- */}
          {/* SECTION 1: VISUAL OVERVIEW FLOW DIAGRAM                          */}
          {/* ---------------------------------------------------------------- */}
          <section id="guia-flujo" className="scroll-mt-24 space-y-5">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                01. Visión general
              </p>
              <h2 className="font-display text-2xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
                El recorrido completo en 4 pasos
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                PhotoAudit separa el diagnóstico de la reparación para que nunca modifiques un
                archivo por accidente. Primero lee tu disco en modo solo lectura; después busca
                copias íntegras en tus discos de respaldo; por último te deja comparar lado a lado y
                sustituir con copia de cuarentena.
              </p>
            </div>

            {/* Graphic Flow Diagram */}
            <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 sm:p-6 dark:border-[#262930] dark:bg-[#1A1C20]">
              <div className="grid grid-cols-1 gap-5 md:grid-cols-4">
                {/* Step 1 */}
                <div className="relative flex flex-col justify-between space-y-3 border-b border-[#C1C9D6] pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-5 dark:border-[#262930]">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-[#2563EB] dark:text-[#60A5FA]">
                      <span className="font-mono font-bold">PASO 1</span>
                      <HardDrive className="h-4 w-4" />
                    </div>
                    <h3 className="text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                      Auditar disco principal
                    </h3>
                    <p className="text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                      Analiza cada JPEG, PNG o RAW en modo solo lectura y separa las fotos dañadas y
                      sospechosas con sus huellas.
                    </p>
                  </div>
                  <p className="font-mono text-[11px] text-[#47505E] dark:text-[#8A92A0]">
                    Salida: lista + .csv / .json
                  </p>
                </div>

                {/* Step 2 */}
                <div className="relative flex flex-col justify-between space-y-3 border-b border-[#C1C9D6] pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-5 dark:border-[#262930]">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-[#2563EB] dark:text-[#60A5FA]">
                      <span className="font-mono font-bold">PASO 2</span>
                      <FolderSearch className="h-4 w-4" />
                    </div>
                    <h3 className="text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                      Buscar en respaldos
                    </h3>
                    <p className="text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                      Escanea uno o varios discos duros en cola (batch) buscando copias 100 % sanas
                      para cada foto con errores.
                    </p>
                  </div>
                  <p className="font-mono text-[11px] text-[#47505E] dark:text-[#8A92A0]">
                    Motor forense de 5 niveles
                  </p>
                </div>

                {/* Step 3 */}
                <div className="relative flex flex-col justify-between space-y-3 border-b border-[#C1C9D6] pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-5 dark:border-[#262930]">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-[#16A34A] dark:text-[#4ADE80]">
                      <span className="font-mono font-bold">PASO 3</span>
                      <ShieldCheck className="h-4 w-4" />
                    </div>
                    <h3 className="text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                      Comparar y sustituir
                    </h3>
                    <p className="text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                      Inspecciona original dañado vs. repuesto sano lado a lado y reemplaza en disco
                      guardando respaldo en <span className="font-mono">_cuarentena/</span>.
                    </p>
                  </div>
                  <p className="font-mono text-[11px] text-[#16A34A] dark:text-[#4ADE80]">
                    Verificado byte a byte
                  </p>
                </div>

                {/* Step 4 */}
                <div className="flex flex-col justify-between space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-[#47505E] dark:text-[#9BA1AE]">
                      <span className="font-mono font-bold">CUENTA</span>
                      <History className="h-4 w-4" />
                    </div>
                    <h3 className="text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                      Sesiones e histórico
                    </h3>
                    <p className="text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                      Memoriza sesiones de recuperación con tu disco principal, tus discos de
                      respaldo y el registro de todo lo realizado.
                    </p>
                  </div>
                  <p className="font-mono text-[11px] text-[#47505E] dark:text-[#8A92A0]">
                    Sin subir fotos a la nube
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* ---------------------------------------------------------------- */}
          {/* SECTION 2: INTERACTIVE VISUAL EXAMPLES OF PHOTO CORRUPTION       */}
          {/* ---------------------------------------------------------------- */}
          <section id="guia-paso1" className="scroll-mt-24 space-y-5">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                02. Paso 1 — Análisis forense de carpeta
              </p>
              <h2 className="font-display text-2xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
                Ejemplo gráfico: qué fallos detecta PhotoAudit
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                Selecciona cada estado para ver exactamente cómo luce un archivo dañado frente al
                original sano y cómo lo identifica el motor de análisis.
              </p>
            </div>

            {/* Interactive defect selector */}
            <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 sm:p-6 dark:border-[#262930] dark:bg-[#1A1C20]">
              <div
                role="tablist"
                aria-label="Ejemplos de estado de fotografía"
                className="flex flex-wrap gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-1 dark:border-[#262930] dark:bg-[#121316]"
              >
                {DEFECT_EXAMPLES.map((ex) => {
                  const active = ex.id === selectedDefect;
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedDefect(ex.id)}
                      className={`flex-1 rounded-md px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors ${
                        active
                          ? 'bg-[#E6EBF1] text-[#14171F] shadow-xs dark:bg-[#23262D] dark:text-[#F1F3F5]'
                          : 'text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                      }`}
                    >
                      {ex.tabLabel}
                    </button>
                  );
                })}
              </div>

              {/* Visual stage + diagnostic breakdown */}
              <div className="mt-6 grid grid-cols-1 items-stretch gap-6 md:grid-cols-12">
                {/* Visual Photo Simulation Frame */}
                <div className="md:col-span-6">
                  <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg border border-[#C1C9D6] bg-[#16181C] dark:border-[#2E323C]">
                    {selectedDefect === 'corrupt_raw' ? (
                      /* Corrupt binary file visual representation */
                      <div className="flex h-full w-full flex-col justify-between bg-[#14161B] p-4 font-mono text-[11px] text-[#9BA1AE]">
                        <div className="flex items-center justify-between text-[#F87171]">
                          <span className="font-semibold">Error de decodificación</span>
                          <span>0 × 0 px</span>
                        </div>
                        <div className="space-y-1 rounded border border-[#DC2626]/35 bg-[#1B1316] p-3 text-[10px] leading-relaxed text-[#FCA5A5]">
                          <p>00000000: 00 00 00 00 4F A9 1C 00 FF 00 00 00</p>
                          <p>00000010: 00 00 00 00 00 00 00 00 7E 2B 99 10</p>
                          <p className="text-[#F87171]">
                            Cabecera esperada TIFF/CR2 (49 49 2A 00) ausente
                          </p>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-[#8A92A0]">
                          <span>Sin preview JPEG embebido</span>
                          <span className="text-[#60A5FA]">Rescate forense activo</span>
                        </div>
                      </div>
                    ) : !imgFailed ? (
                      <>
                        <img
                          src={samplePhotoUrl}
                          alt={`Ejemplo visual de fotografía en estado: ${activeDefect.tabLabel}`}
                          referrerPolicy="no-referrer"
                          onError={() => setImgFailed(true)}
                          className={`h-full w-full object-cover transition-all duration-200 ${
                            selectedDefect === 'thumbnail'
                              ? 'scale-105 blur-[3.5px] contrast-90 saturate-75'
                              : ''
                          }`}
                        />

                        {/* Gray truncated band overlay */}
                        {selectedDefect === 'gray_band' && (
                          <div
                            aria-hidden="true"
                            className="absolute inset-x-0 bottom-0 h-[44%] border-t-2 border-dashed border-[#DC2626] bg-[#7D828B] flex flex-col items-center justify-center px-4 text-center"
                          >
                            <span className="font-mono text-xs font-bold text-white">
                              Franja gris uniforme (44 % de filas sin datos)
                            </span>
                            <span className="mt-1 text-[11px] text-white/85">
                              Corte detectado en la fila 56 % · Falta marcador final FF D9
                            </span>
                          </div>
                        )}

                        {/* Top intact zone callout for gray_band */}
                        {selectedDefect === 'gray_band' && (
                          <div
                            aria-hidden="true"
                            className="absolute inset-x-2 top-2 rounded border border-[#2563EB]/80 bg-[#121316]/80 px-2.5 py-1.5 text-[11px] text-white backdrop-blur-xs"
                          >
                            Zona superior sana (0 % – 56 %): PhotoAudit extrae su huella visual de
                            aquí
                          </div>
                        )}

                        {/* Thumbnail pixelation callout */}
                        {selectedDefect === 'thumbnail' && (
                          <div
                            aria-hidden="true"
                            className="absolute inset-x-2 bottom-2 rounded bg-[#121316]/85 px-3 py-2 text-[11px] text-[#FDE68A]"
                          >
                            Resolución reducida a 320 × 240 px · 18 KB (posible miniatura en lugar
                            del original)
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center p-6 text-center text-xs text-[#9BA1AE]">
                        Vista de ejemplo fotográfico ({activeDefect.tabLabel})
                      </div>
                    )}
                  </div>

                  {/* Mini Row Luminance Profile SVG when gray_band is active */}
                  {selectedDefect === 'gray_band' && (
                    <div className="mt-3 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3 dark:border-[#262930] dark:bg-[#14161A]">
                      <div className="flex items-center justify-between text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                        <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                          Perfil de detalle por filas (arriba → abajo)
                        </span>
                        <span className="font-mono text-[#DC2626] dark:text-[#F87171]">
                          Plano desde 56 %
                        </span>
                      </div>
                      <svg
                        viewBox="0 0 320 44"
                        className="mt-2 h-11 w-full"
                        role="img"
                        aria-label="Gráfico de detalle por filas mostrando caída brusca a cero en la banda gris"
                      >
                        <rect
                          x="180"
                          y="4"
                          width="136"
                          height="36"
                          rx="3"
                          className="fill-[#DC2626]/15"
                        />
                        <polyline
                          fill="none"
                          stroke="#2563EB"
                          strokeWidth="2"
                          points="4,14 20,24 36,10 52,28 68,16 84,22 100,12 116,26 132,14 148,25 164,15 178,20"
                        />
                        <polyline
                          fill="none"
                          stroke="#DC2626"
                          strokeWidth="2"
                          points="178,20 182,38 316,38"
                        />
                        <line
                          x1="180"
                          y1="4"
                          x2="180"
                          y2="40"
                          stroke="#DC2626"
                          strokeDasharray="3 2"
                          strokeWidth="1"
                        />
                      </svg>
                    </div>
                  )}
                </div>

                {/* Diagnostic Text Breakdown */}
                <div className="flex flex-col justify-between space-y-4 md:col-span-6">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                      <span className="font-mono font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                        {activeDefect.fileName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          activeDefect.statusTone === 'ok'
                            ? 'font-semibold text-[#16A34A] dark:text-[#4ADE80]'
                            : activeDefect.statusTone === 'warn'
                              ? 'font-semibold text-[#D97706] dark:text-[#FBBF24]'
                              : 'font-semibold text-[#DC2626] dark:text-[#F87171]'
                        }
                      >
                        {activeDefect.statusLabel}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{activeDefect.resolution}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activeDefect.sizeLabel}</span>
                    </div>

                    <h3 className="text-base font-bold text-[#14171F] dark:text-[#F1F3F5]">
                      {activeDefect.tabLabel}
                    </h3>

                    <p className="text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                      {activeDefect.summary}
                    </p>

                    <div className="space-y-2.5 border-t border-[#C1C9D6] pt-3.5 text-xs dark:border-[#262930]">
                      <div>
                        <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                          Cómo lo detecta PhotoAudit
                        </p>
                        <p className="mt-0.5 leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                          {activeDefect.howDetected}
                        </p>
                      </div>
                      <div>
                        <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                          Qué hace para rescatarlo
                        </p>
                        <p className="mt-0.5 leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                          {activeDefect.whatPhotoAuditDoes}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Export / Reimport tip */}
                  <div className="flex items-start gap-2.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3 text-xs dark:border-[#262930] dark:bg-[#14161A]">
                    <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                    <p className="leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                      <strong className="text-[#14171F] dark:text-[#F1F3F5]">
                        Ahorra tiempo con Exportar e Importar:
                      </strong>{' '}
                      al terminar el Paso 1 puedes guardar el resultado en{' '}
                      <span className="font-mono">.csv</span> o{' '}
                      <span className="font-mono">.json</span> (o en tu cuenta) y volver a
                      importarlo otro día para saltar directo al Paso 2 sin repetir el escaneo.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ---------------------------------------------------------------- */}
          {/* SECTION 3: STEP 2 FORENSIC WATERFALL & BATCH QUEUE               */}
          {/* ---------------------------------------------------------------- */}
          <section id="guia-paso2" className="scroll-mt-24 space-y-5">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                03. Paso 2 — Búsqueda en discos de respaldo
              </p>
              <h2 className="font-display text-2xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
                Cascada forense de 5 niveles y búsqueda por lotes
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                Para cada archivo sano encontrado en tus discos secundarios, PhotoAudit comprueba en
                orden estas señales hasta encontrar correspondencia con tus fotos dañadas — y nunca
                propone sustituir un archivo por otro de extensión distinta.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left: 5-tier matching cascade */}
              <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 lg:col-span-7 dark:border-[#262930] dark:bg-[#1A1C20]">
                <h3 className="text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                  Cómo empareja cada foto dañada con su copia sana
                </h3>
                <ol className="mt-4 divide-y divide-[#C1C9D6] text-xs dark:divide-[#262930]">
                  {[
                    {
                      step: '01',
                      title: 'Huella visual completa y zona superior intacta (dHash)',
                      desc: 'Reconoce la foto aunque la copia esté renombrada o tenga una banda gris inferior, comparando la parte superior sana.',
                    },
                    {
                      step: '02',
                      title: 'Miniatura y metadatos EXIF de disparo',
                      desc: 'Si la imagen principal no abre, rescata la miniatura incrustada o empareja por fecha exacta al segundo + cámara + exposición.',
                    },
                    {
                      step: '03',
                      title: 'Bloques binarios intactos y tamaño exacto',
                      desc: 'Para archivos RAW o JPEG muy dañados, compara fragmentos binarios supervivientes y tamaño exacto en bytes.',
                    },
                    {
                      step: '04',
                      title: 'Fecha de modificación del archivo en disco',
                      desc: 'Último recurso para archivos con cabecera destruida: cruza su sello temporal con el instante EXIF de la copia sana.',
                    },
                    {
                      step: '05',
                      title: 'Nombre de archivo + filtro estricto de extensión',
                      desc: 'Comprueba coincidencias de nombre manteniendo siempre la misma extensión (nunca reemplaza un .cr2 por un .jpg).',
                    },
                  ].map((tier) => (
                    <li key={tier.step} className="flex gap-3.5 py-3 first:pt-0 last:pb-0">
                      <span className="font-mono text-xs font-bold text-[#2563EB] tabular-nums dark:text-[#60A5FA]">
                        {tier.step}
                      </span>
                      <div>
                        <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                          {tier.title}
                        </p>
                        <p className="mt-0.5 leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                          {tier.desc}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Right: Batch queue & Saved Presets visual mockup */}
              <div className="flex flex-col justify-between rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 lg:col-span-5 dark:border-[#262930] dark:bg-[#1A1C20]">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                      Cola por lotes (Batch)
                    </h3>
                    <Layers className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                    Añade varias carpetas o discos de respaldo de una vez y pulsa{' '}
                    <strong className="text-[#14171F] dark:text-[#F1F3F5]">Iniciar lote</strong>:
                    se escanean automáticamente uno detrás de otro.
                  </p>

                  {/* Mini schematic of a sequential batch queue */}
                  <div className="mt-4 space-y-2 font-mono text-[11px]">
                    <div className="flex items-center justify-between rounded-lg border border-[#16A34A]/35 bg-[#16A34A]/8 px-3 py-2 text-[#15803D] dark:text-[#4ADE80]">
                      <span>1. Backup_Toshiba_2TB</span>
                      <span>Completado · 4 rep.</span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg border border-[#2563EB]/45 bg-[#2563EB]/10 px-3 py-2 text-[#2563EB] dark:text-[#60A5FA]">
                      <span>2. NAS_Fotos_Familia</span>
                      <span>Escaneando…</span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] px-3 py-2 text-[#47505E] dark:border-[#262930] dark:bg-[#14161A] dark:text-[#9BA1AE]">
                      <span>3. Disco_WD_Rojo_2021</span>
                      <span>En espera</span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 border-t border-[#C1C9D6] pt-3.5 text-xs text-[#47505E] dark:border-[#262930] dark:text-[#9BA1AE]">
                  Puedes pulsar{' '}
                  <strong className="text-[#14171F] dark:text-[#F1F3F5]">Guardar lote</strong> para
                  reutilizar esas carpetas en búsquedas futuras o exportarlas en{' '}
                  <span className="font-mono">.json</span>.
                </div>
              </div>
            </div>
          </section>

          {/* ---------------------------------------------------------------- */}
          {/* SECTION 4: INTERACTIVE BEFORE/AFTER SAFE REPLACEMENT DEMO        */}
          {/* ---------------------------------------------------------------- */}
          <section id="guia-paso3" className="scroll-mt-24 space-y-5">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                04. Paso 3 — Comparador y sustitución en disco
              </p>
              <h2 className="font-display text-2xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
                Ejemplo gráfico: qué ocurre al sustituir una foto dañada
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                Cuando PhotoAudit encuentra repuestos sanos, los muestra lado a lado para que
                verifiques visualmente la calidad. Prueba el botón inferior para ver cómo actúa la
                carpeta de seguridad <span className="font-mono">_cuarentena/</span>.
              </p>
            </div>

            <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 sm:p-6 dark:border-[#262930] dark:bg-[#1A1C20]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#C1C9D6] pb-4 dark:border-[#262930]">
                <div className="text-xs text-[#47505E] dark:text-[#9BA1AE]">
                  Estado de la demostración:{' '}
                  <strong className="text-[#14171F] dark:text-[#F1F3F5]">
                    {simulatedReplaced
                      ? 'Después de pulsar «Sustituir en disco»'
                      : 'Antes de sustituir (comparación visual)'}
                  </strong>
                </div>
                <button
                  type="button"
                  onClick={() => setSimulatedReplaced((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8]"
                >
                  {simulatedReplaced ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5" />
                      Ver estado anterior
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Ver qué ocurre al sustituir
                    </>
                  )}
                </button>
              </div>

              {/* Side-by-side comparison visual */}
              <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
                {/* Left: Primary disk folder */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                      Disco principal · D:\Fotos\Viaje\IMG_4821.JPG
                    </span>
                    <span
                      className={
                        simulatedReplaced
                          ? 'font-semibold text-[#16A34A] dark:text-[#4ADE80]'
                          : 'font-semibold text-[#DC2626] dark:text-[#F87171]'
                      }
                    >
                      {simulatedReplaced ? 'Reparada (4,8 MB)' : 'Dañada (2,1 MB)'}
                    </span>
                  </div>
                  <div className="relative aspect-[4/3] overflow-hidden rounded-lg border border-[#C1C9D6] bg-[#16181C] dark:border-[#2E323C]">
                    {!imgFailed && (
                      <img
                        src={samplePhotoUrl}
                        alt="Archivo en el disco principal"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    )}
                    {!simulatedReplaced && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-x-0 bottom-0 h-[44%] border-t-2 border-dashed border-[#DC2626] bg-[#7D828B] flex items-center justify-center text-xs font-semibold text-white"
                      >
                        Archivo original con banda gris
                      </div>
                    )}
                    {simulatedReplaced && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-x-2 bottom-2 rounded bg-[#16A34A]/90 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        Copia sana escrita y verificada en su ubicación original
                      </div>
                    )}
                  </div>
                </div>

                {/* Right: Backup disk OR Quarantine result */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                      {simulatedReplaced
                        ? 'Respaldo automático · D:\\Fotos\\_cuarentena\\Viaje\\'
                        : 'Disco de respaldo · E:\\Backup_2TB\\IMG_4821.JPG'}
                    </span>
                    <span className="font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                      {simulatedReplaced ? 'A salvo en cuarentena' : 'Repuesto sano (4,8 MB)'}
                    </span>
                  </div>

                  {simulatedReplaced ? (
                    <div className="flex aspect-[4/3] flex-col justify-between rounded-lg border border-[#16A34A]/35 bg-[#D7DCE4] p-4 dark:border-[#4ADE80]/30 dark:bg-[#14161A]">
                      <div className="space-y-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-[#15803D] dark:text-[#4ADE80]">
                          <FolderCheck className="h-4 w-4" />
                          Estructura resultante en tu disco
                        </div>
                        <div className="space-y-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] p-3 font-mono text-[11px] dark:border-[#262930] dark:bg-[#1A1C20]">
                          <p className="text-[#14171F] dark:text-[#F1F3F5]">D:\Fotos\</p>
                          <p className="pl-4 text-[#16A34A] dark:text-[#4ADE80]">
                            ├── Viaje\IMG_4821.JPG ← Foto sana (4,8 MB)
                          </p>
                          <p className="pl-4 text-[#D97706] dark:text-[#FBBF24]">
                            └── _cuarentena\Viaje\IMG_4821.JPG ← Original dañado
                          </p>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                        En futuros análisis PhotoAudit ignora automáticamente{' '}
                        <span className="font-mono">_cuarentena/</span> y tu foto reparada ya
                        aparecerá como <strong className="text-[#16A34A] dark:text-[#4ADE80]">sana</strong>.
                        Si hay varios repuestos para la misma foto, solo tienes que elegir el mejor.
                      </p>
                    </div>
                  ) : (
                    <div className="relative aspect-[4/3] overflow-hidden rounded-lg border border-[#C1C9D6] bg-[#16181C] dark:border-[#2E323C]">
                      {!imgFailed && (
                        <img
                          src={samplePhotoUrl}
                          alt="Copia sana encontrada en el disco de respaldo"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      )}
                      <div
                        aria-hidden="true"
                        className="absolute inset-x-2 bottom-2 rounded bg-[#121316]/80 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-xs"
                      >
                        4032 × 3024 px · 4,8 MB · Cabecera y fin de archivo íntegros
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* ---------------------------------------------------------------- */}
          {/* SECTION 5: RECOVERY SESSIONS & PERSONAL ACCOUNT HISTORY          */}
          {/* ---------------------------------------------------------------- */}
          <section id="guia-sesiones" className="scroll-mt-24 space-y-5">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                05. Cuenta personal, sesiones e histórico
              </p>
              <h2 className="font-display text-2xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
                Sesiones de recuperación memorizadas por usuario
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                Si inicias sesión con Google o con tu correo electrónico, dispones de un espacio
                privado donde organizar distintos trabajos de recuperación sin mezclar discos.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
              <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#262930] dark:bg-[#1A1C20]">
                <HardDrive className="h-5 w-5 text-[#2563EB] dark:text-[#60A5FA]" />
                <h3 className="mt-3 text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                  Sesiones nombrables
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                  Crea una sesión como «Disco Familia 4TB», asigna el disco principal a revisar y
                  todos los discos de recuperación. Puedes renombrarla, editar discos o borrarla en
                  cualquier momento.
                </p>
              </div>

              <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#262930] dark:bg-[#1A1C20]">
                <History className="h-5 w-5 text-[#2563EB] dark:text-[#60A5FA]" />
                <h3 className="mt-3 text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                  Histórico automático
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                  Cada auditoría, búsqueda en lote, lote guardado o fotografía sustituida queda
                  registrada con fecha y estadísticas para saber siempre qué has revisado ya.
                </p>
              </div>

              <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#262930] dark:bg-[#1A1C20]">
                <Cloud className="h-5 w-5 text-[#16A34A] dark:text-[#4ADE80]" />
                <h3 className="mt-3 text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                  Análisis sincronizados
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                  Los informes con errores y lotes de carpetas se guardan en tu cuenta (solo
                  metadatos y huellas, nunca las fotos reales) para retomar el trabajo otro día.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] px-5 py-4 dark:border-[#262930] dark:bg-[#1A1C20]">
              <p className="text-xs text-[#47505E] dark:text-[#9BA1AE]">
                Cuando actives una sesión desde{' '}
                <strong className="text-[#14171F] dark:text-[#F1F3F5]">Sesiones e histórico</strong>
                , se cargarán automáticamente su disco principal y toda la cola de discos de
                recuperación.
              </p>
              <button
                type="button"
                onClick={onGoToSessions}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#B2BCCA] bg-[#D7DCE4] px-3.5 py-2 text-xs font-semibold text-[#14171F] whitespace-nowrap shrink-0 hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#14161A] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
              >
                Abrir Sesiones e histórico
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </section>

          {/* ---------------------------------------------------------------- */}
          {/* SECTION 6: BROWSER COMPATIBILITY & PRIVACY                       */}
          {/* ---------------------------------------------------------------- */}
          <section id="guia-navegadores" className="scroll-mt-24 space-y-5">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                06. Compatibilidad y seguridad
              </p>
              <h2 className="font-display text-2xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
                Navegadores recomendados y garantía de privacidad
              </h2>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] dark:border-[#262930] dark:bg-[#1A1C20]">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead className="border-b border-[#C1C9D6] bg-[#D7DCE4] text-[#47505E] dark:border-[#262930] dark:bg-[#14161A] dark:text-[#9BA1AE]">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Función</th>
                    <th className="px-4 py-3 font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                      Chrome / Edge (Recomendado)
                    </th>
                    <th className="px-4 py-3 font-semibold">Brave / Safari / Firefox</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#C1C9D6] dark:divide-[#262930]">
                  <tr>
                    <td className="px-4 py-3 font-medium text-[#14171F] dark:text-[#F1F3F5]">
                      Análisis forense (Paso 1) y búsqueda en lote (Paso 2)
                    </td>
                    <td className="px-4 py-3 text-[#16A34A] dark:text-[#4ADE80]">
                      Completo (acceso nativo)
                    </td>
                    <td className="px-4 py-3 text-[#16A34A] dark:text-[#4ADE80]">
                      Completo (selector universal)
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-medium text-[#14171F] dark:text-[#F1F3F5]">
                      Sustitución automática en disco con _cuarentena/
                    </td>
                    <td className="px-4 py-3 text-[#16A34A] dark:text-[#4ADE80]">
                      Sí, en 1 clic y en lote
                    </td>
                    <td className="px-4 py-3 text-[#47505E] dark:text-[#9BA1AE]">
                      Descarga del repuesto + marcado manual
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-medium text-[#14171F] dark:text-[#F1F3F5]">
                      Recordar acceso directo a carpetas en lotes y sesiones
                    </td>
                    <td className="px-4 py-3 text-[#16A34A] dark:text-[#4ADE80]">
                      Sí (solo confirma permiso al recargar)
                    </td>
                    <td className="px-4 py-3 text-[#47505E] dark:text-[#9BA1AE]">
                      Botón «Reconectar» en 1 clic por carpeta
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-medium text-[#14171F] dark:text-[#F1F3F5]">
                      Privacidad de fotografías originales
                    </td>
                    <td className="px-4 py-3 text-[#14171F] dark:text-[#F1F3F5]" colSpan={2}>
                      100 % local en tu ordenador — ningún archivo de imagen se sube jamás a un
                      servidor.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Bottom Action Strip */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#262930] dark:bg-[#1A1C20]">
              <div className="flex items-start gap-3">
                <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[#16A34A] dark:text-[#4ADE80]" />
                <div>
                  <h3 className="text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                    Consejo de oro antes de empezar
                  </h3>
                  <p className="mt-0.5 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                    Mantén activada la opción de copia en{' '}
                    <span className="font-mono">_cuarentena/</span> al sustituir y nunca desconectes
                    un disco externo mientras una escritura está en curso.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onGoToStep2}
                  className="rounded-lg border border-[#B2BCCA] px-3.5 py-2 text-xs font-semibold text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                >
                  Ir al Paso 2
                </button>
                <button
                  type="button"
                  onClick={onGoToStep1}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  Empezar auditoría
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
