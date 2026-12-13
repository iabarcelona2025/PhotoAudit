import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { auth, FIREBASE_PROJECT_ID, googleProvider } from './client';

export interface AuthActionResult {
  ok: boolean;
  error?: string;
  needsEmailProviderSetup?: boolean;
  unauthorizedDomain?: string;
  needsVerification?: boolean;
}

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isVerified: boolean;
  signInWithGoogle: () => Promise<AuthActionResult>;
  signInWithEmail: (email: string, password: string) => Promise<AuthActionResult>;
  registerWithEmail: (
    displayName: string,
    email: string,
    password: string
  ) => Promise<AuthActionResult>;
  resendVerificationEmail: () => Promise<AuthActionResult>;
  refreshVerificationStatus: () => Promise<boolean>;
  requestPasswordReset: (email: string) => Promise<AuthActionResult>;
  signOutUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mapFirebaseAuthError(err: unknown): {
  message: string;
  needsEmailProviderSetup?: boolean;
  unauthorizedDomain?: string;
} {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';

  switch (code) {
    case 'auth/unauthorized-domain': {
      const host =
        typeof window !== 'undefined' && window.location.hostname
          ? window.location.hostname
          : '';
      return {
        unauthorizedDomain: host,
        message: host
          ? `Este dominio (${host}) aún no está autorizado en Firebase Authentication. Añádelo en la consola de Firebase → Authentication → Settings → Dominios autorizados.`
          : 'Este dominio aún no está autorizado en Firebase Authentication. Añádelo en Authentication → Settings → Dominios autorizados.',
      };
    }
    case 'auth/operation-not-allowed':
      return {
        needsEmailProviderSetup: true,
        message: `El inicio de sesión con correo y contraseña aún no está activado en tu consola de Firebase (proyecto ${FIREBASE_PROJECT_ID}). Actívalo en Authentication → Sign-in method → Correo electrónico/contraseña, o entra ahora con Google.`,
      };
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return { message: 'Correo o contraseña incorrectos. Comprueba tus datos e inténtalo de nuevo.' };
    case 'auth/email-already-in-use':
      return { message: 'Ya existe una cuenta registrada con este correo electrónico.' };
    case 'auth/invalid-email':
      return { message: 'El formato del correo electrónico no es válido.' };
    case 'auth/weak-password':
      return { message: 'La contraseña debe tener al menos 6 caracteres.' };
    case 'auth/too-many-requests':
      return {
        message: 'Demasiados intentos seguidos. Espera unos minutos antes de volver a intentarlo.',
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return { message: 'Se cerró la ventana de inicio de sesión antes de completar el acceso.' };
    case 'auth/popup-blocked':
      return {
        message: 'El navegador bloqueó la ventana emergente de Google. Permite ventanas emergentes para este sitio.',
      };
    case 'auth/network-request-failed':
      return { message: 'No se pudo conectar con Firebase. Revisa tu conexión a internet.' };
    default:
      return {
        message:
          err instanceof Error && err.message
            ? err.message
            : 'No se pudo completar la autenticación.',
      };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [verifiedFlag, setVerifiedFlag] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setVerifiedFlag(Boolean(nextUser?.emailVerified));
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<AuthActionResult> => {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setUser(cred.user);
      setVerifiedFlag(Boolean(cred.user.emailVerified));
      return { ok: true, needsVerification: !cred.user.emailVerified };
    } catch (err) {
      const mapped = mapFirebaseAuthError(err);
      return {
        ok: false,
        error: mapped.message,
        needsEmailProviderSetup: mapped.needsEmailProviderSetup,
        unauthorizedDomain: mapped.unauthorizedDomain,
      };
    }
  }, []);

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      try {
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        setUser(cred.user);
        setVerifiedFlag(Boolean(cred.user.emailVerified));
        return { ok: true, needsVerification: !cred.user.emailVerified };
      } catch (err) {
        const mapped = mapFirebaseAuthError(err);
        return {
          ok: false,
          error: mapped.message,
          needsEmailProviderSetup: mapped.needsEmailProviderSetup,
          unauthorizedDomain: mapped.unauthorizedDomain,
        };
      }
    },
    []
  );

  const registerWithEmail = useCallback(
    async (displayName: string, email: string, password: string): Promise<AuthActionResult> => {
      try {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        const cleanName = displayName.trim().slice(0, 120);
        if (cleanName) {
          await updateProfile(cred.user, { displayName: cleanName });
        }
        try {
          await sendEmailVerification(cred.user);
        } catch {
          // Non-fatal if verification email hits rate limits
        }
        setUser(cred.user);
        setVerifiedFlag(Boolean(cred.user.emailVerified));
        return { ok: true, needsVerification: !cred.user.emailVerified };
      } catch (err) {
        const mapped = mapFirebaseAuthError(err);
        return {
          ok: false,
          error: mapped.message,
          needsEmailProviderSetup: mapped.needsEmailProviderSetup,
          unauthorizedDomain: mapped.unauthorizedDomain,
        };
      }
    },
    []
  );

  const resendVerificationEmail = useCallback(async (): Promise<AuthActionResult> => {
    if (!auth.currentUser) {
      return { ok: false, error: 'No hay ninguna sesión iniciada.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return { ok: true };
    } catch (err) {
      const mapped = mapFirebaseAuthError(err);
      return { ok: false, error: mapped.message };
    }
  }, []);

  const refreshVerificationStatus = useCallback(async (): Promise<boolean> => {
    if (!auth.currentUser) return false;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    const verified = Boolean(auth.currentUser.emailVerified);
    setUser(auth.currentUser);
    setVerifiedFlag(verified);
    return verified;
  }, []);

  const requestPasswordReset = useCallback(async (email: string): Promise<AuthActionResult> => {
    try {
      await sendPasswordResetEmail(auth, email.trim());
      return { ok: true };
    } catch (err) {
      const mapped = mapFirebaseAuthError(err);
      return {
        ok: false,
        error: mapped.message,
        needsEmailProviderSetup: mapped.needsEmailProviderSetup,
        unauthorizedDomain: mapped.unauthorizedDomain,
      };
    }
  }, []);

  const signOutUser = useCallback(async () => {
    await signOut(auth);
    setUser(null);
    setVerifiedFlag(false);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      authReady,
      isVerified: verifiedFlag,
      signInWithGoogle,
      signInWithEmail,
      registerWithEmail,
      resendVerificationEmail,
      refreshVerificationStatus,
      requestPasswordReset,
      signOutUser,
    }),
    [
      user,
      authReady,
      verifiedFlag,
      signInWithGoogle,
      signInWithEmail,
      registerWithEmail,
      resendVerificationEmail,
      refreshVerificationStatus,
      requestPasswordReset,
      signOutUser,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth debe utilizarse dentro de AuthProvider.');
  }
  return ctx;
}
