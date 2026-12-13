import { FormEvent, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  Mail,
  User as UserIcon,
  X,
} from 'lucide-react';
import { useAuth } from '../firebase/authContext';
import { FIREBASE_PROJECT_ID } from '../firebase/client';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

type AuthTab = 'login' | 'register' | 'reset';

export function AuthModal({ open, onClose, onSuccess }: AuthModalProps) {
  const { signInWithGoogle, signInWithEmail, registerWithEmail, requestPasswordReset } = useAuth();
  const [tab, setTab] = useState<AuthTab>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsEmailSetup, setNeedsEmailSetup] = useState(false);
  const [unauthorizedDomain, setUnauthorizedDomain] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  if (!open) return null;

  const resetFeedback = () => {
    setError(null);
    setInfoMsg(null);
    setNeedsEmailSetup(false);
    setUnauthorizedDomain(null);
    setCopiedDomain(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    resetFeedback();

    if (!email.trim()) {
      setError('Introduce tu correo electrónico.');
      return;
    }

    setBusy(true);
    try {
      if (tab === 'reset') {
        const res = await requestPasswordReset(email);
        if (res.ok) {
          setInfoMsg('Hemos enviado un enlace de recuperación a tu correo electrónico.');
        } else {
          setError(res.error ?? 'No se pudo enviar el correo de recuperación.');
          setNeedsEmailSetup(Boolean(res.needsEmailProviderSetup));
          setUnauthorizedDomain(res.unauthorizedDomain ?? null);
        }
        return;
      }

      if (password.length < 6) {
        setError('La contraseña debe tener al menos 6 caracteres.');
        return;
      }

      if (tab === 'login') {
        const res = await signInWithEmail(email, password);
        if (res.ok) {
          onSuccess?.(
            res.needsVerification
              ? 'Sesión iniciada. Confirma tu correo para activar el guardado en la nube.'
              : 'Sesión iniciada correctamente.'
          );
          onClose();
        } else {
          setError(res.error ?? 'No se pudo iniciar sesión.');
          setNeedsEmailSetup(Boolean(res.needsEmailProviderSetup));
          setUnauthorizedDomain(res.unauthorizedDomain ?? null);
        }
      } else {
        const res = await registerWithEmail(displayName, email, password);
        if (res.ok) {
          onSuccess?.(
            'Cuenta creada. Te enviamos un correo de verificación para activar el guardado en la nube.'
          );
          onClose();
        } else {
          setError(res.error ?? 'No se pudo crear la cuenta.');
          setNeedsEmailSetup(Boolean(res.needsEmailProviderSetup));
          setUnauthorizedDomain(res.unauthorizedDomain ?? null);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    resetFeedback();
    setBusy(true);
    try {
      const res = await signInWithGoogle();
      if (res.ok) {
        onSuccess?.('Sesión iniciada con Google.');
        onClose();
      } else {
        setError(res.error ?? 'No se pudo iniciar sesión con Google.');
        setUnauthorizedDomain(res.unauthorizedDomain ?? null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-6 shadow-2xl dark:border-[#282B33] dark:bg-[#1A1C20]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="auth-modal-title"
              className="font-display text-xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]"
            >
              {tab === 'login'
                ? 'Iniciar sesión en PhotoAudit'
                : tab === 'register'
                  ? 'Crear cuenta personal'
                  : 'Recuperar contraseña'}
            </h2>
            <p className="mt-1 text-xs text-[#47505E] dark:text-[#9BA1AE]">
              Guarda tus sesiones de recuperación, discos memorizados, análisis e histórico privado.
              Tus fotos nunca se suben a la nube.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana"
            className="rounded-lg p-1.5 text-[#47505E] hover:bg-[#CED5DF] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:bg-[#23262D] dark:hover:text-[#F1F3F5]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode selector */}
        {tab !== 'reset' && (
          <div className="mt-5 grid grid-cols-2 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-1 dark:border-[#262930] dark:bg-[#121316]">
            <button
              type="button"
              onClick={() => {
                setTab('login');
                resetFeedback();
              }}
              className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                tab === 'login'
                  ? 'bg-[#E6EBF1] text-[#14171F] shadow-xs dark:bg-[#23262D] dark:text-[#F1F3F5]'
                  : 'text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
              }`}
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('register');
                resetFeedback();
              }}
              className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                tab === 'register'
                  ? 'bg-[#E6EBF1] text-[#14171F] shadow-xs dark:bg-[#23262D] dark:text-[#F1F3F5]'
                  : 'text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
              }`}
            >
              Registrarse
            </button>
          </div>
        )}

        {/* Google instant sign-in */}
        {tab !== 'reset' && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGoogle()}
              className="mt-4 flex w-full items-center justify-center gap-2.5 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-4 py-2.5 text-xs font-semibold text-[#14171F] transition-colors hover:bg-[#CED5DF] disabled:opacity-50 dark:border-[#323640] dark:bg-[#16181C] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.14-4.06 1.14-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.28v-3.1H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.38l4-3.1z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.62l4 3.1c.95-2.84 3.6-4.95 6.72-4.95z"
                />
              </svg>
              Continuar con Google (verificado al instante)
            </button>

            <div className="my-4 flex items-center gap-3 text-[11px] text-[#8A92A0]">
              <span className="h-px flex-1 bg-[#E2E5EC] dark:bg-[#262930]" />
              <span>o con tu correo electrónico</span>
              <span className="h-px flex-1 bg-[#E2E5EC] dark:bg-[#262930]" />
            </div>
          </>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          {tab === 'register' && (
            <div>
              <label
                htmlFor="auth-name"
                className="mb-1 block text-xs font-medium text-[#14171F] dark:text-[#E5E7EB]"
              >
                Nombre (opcional)
              </label>
              <div className="relative">
                <UserIcon className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#8A92A0]" />
                <input
                  id="auth-name"
                  type="text"
                  maxLength={120}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Tu nombre"
                  className="w-full rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] py-2 pl-9 pr-3 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                />
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="auth-email"
              className="mb-1 block text-xs font-medium text-[#14171F] dark:text-[#E5E7EB]"
            >
              Correo electrónico
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#8A92A0]" />
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nombre@correo.com"
                className="w-full rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] py-2 pl-9 pr-3 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
              />
            </div>
          </div>

          {tab !== 'reset' && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="auth-password"
                  className="text-xs font-medium text-[#14171F] dark:text-[#E5E7EB]"
                >
                  Contraseña
                </label>
                {tab === 'login' && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab('reset');
                      resetFeedback();
                    }}
                    className="text-[11px] font-medium text-[#2563EB] hover:underline dark:text-[#60A5FA]"
                  >
                    ¿Olvidaste tu contraseña?
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#8A92A0]" />
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={6}
                  autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                  className="w-full rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] py-2 pl-9 pr-3 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                />
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-[#DC2626]/35 bg-[#DC2626]/8 p-3 text-xs text-[#B91C1C] dark:border-[#F87171]/35 dark:bg-[#DC2626]/15 dark:text-[#FCA5A5]">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1 space-y-2">
                  <p>{error}</p>
                  {needsEmailSetup && (
                    <p className="break-all text-[11px] opacity-90">
                      Consola:{' '}
                      <span className="font-mono">
                        console.firebase.google.com/project/{FIREBASE_PROJECT_ID}/authentication/providers
                      </span>
                    </p>
                  )}
                  {unauthorizedDomain && (
                    <div className="space-y-1.5 rounded-md border border-current/20 bg-black/5 p-2 text-[11px] dark:bg-black/20">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono font-semibold">
                          {unauthorizedDomain}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(unauthorizedDomain);
                              setCopiedDomain(true);
                              window.setTimeout(() => setCopiedDomain(false), 2000);
                            } catch {
                              // Ignore clipboard errors
                            }
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-current/30 px-2 py-0.5 font-semibold hover:bg-black/5 dark:hover:bg-white/10"
                        >
                          {copiedDomain ? (
                            <>
                              <Check className="h-3 w-3" />
                              Copiado
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              Copiar dominio
                            </>
                          )}
                        </button>
                      </div>
                      <p className="break-all opacity-90">
                        Consola:{' '}
                        <span className="font-mono">
                          console.firebase.google.com/project/{FIREBASE_PROJECT_ID}/authentication/settings
                        </span>
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {infoMsg && (
            <div className="flex items-start gap-2 rounded-lg border border-[#16A34A]/35 bg-[#16A34A]/10 p-3 text-xs text-[#15803D] dark:text-[#86EFAC]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{infoMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] disabled:opacity-50"
          >
            {tab === 'reset' && <KeyRound className="h-3.5 w-3.5" />}
            {busy
              ? 'Procesando…'
              : tab === 'login'
                ? 'Iniciar sesión con correo'
                : tab === 'register'
                  ? 'Crear cuenta con correo'
                  : 'Enviar correo de recuperación'}
          </button>

          {tab === 'reset' && (
            <button
              type="button"
              onClick={() => {
                setTab('login');
                resetFeedback();
              }}
              className="w-full py-1 text-center text-xs font-medium text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
            >
              Volver a iniciar sesión
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
