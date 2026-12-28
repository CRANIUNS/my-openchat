import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Lock, Moon, RefreshCw, ShieldCheck, Sun } from 'lucide-react';
import {
  fetchAuthStatus,
  submitPqcLogin,
  submitPqcSetup,
  type AuthStatusResponse,
  type OwnerAuthSession,
} from '../services/pqcAuthClient';

interface AccessGateProps {
  effectiveTheme: 'light' | 'dark';
  notice?: string | null;
  onToggleTheme: () => void;
  onAuthenticated: (session: OwnerAuthSession) => void;
}

export function AccessGate({
  effectiveTheme,
  notice,
  onToggleTheme,
  onAuthenticated,
}: AccessGateProps) {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadStatus = useCallback(async (showSpinner = true) => {
    if (showSpinner) {
      setIsLoadingStatus(true);
    }
    setStatusError(null);
    try {
      const next = await fetchAuthStatus();
      setAuthStatus(next);
    } catch (err) {
      setStatusError(
        err instanceof Error
          ? err.message
          : 'Não foi possível conectar ao servidor de autenticação.'
      );
    } finally {
      if (showSpinner) {
        setIsLoadingStatus(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  const handlePasswordKeyCheck = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!authStatus || isSubmitting) return;

    setFormError(null);
    const isSetup = !authStatus.configured;

    if (!password) {
      setFormError('Informe sua senha de acesso.');
      return;
    }

    if (password.length > 512) {
      setFormError('A senha deve ter no máximo 512 caracteres.');
      return;
    }

    if (isSetup) {
      if (password.trim().length < 8) {
        setFormError('A senha deve ter pelo menos 8 caracteres.');
        return;
      }
      if (password !== confirmPassword) {
        setFormError('As senhas digitadas não conferem.');
        return;
      }
    }

    const currentChallengeSnapshot = authStatus;
    setAuthStatus((prev) =>
      prev ? { ...prev, challengeId: '', challengeB64: '' } : prev
    );

    setIsSubmitting(true);
    try {
      const session = isSetup
        ? await submitPqcSetup(password, currentChallengeSnapshot)
        : await submitPqcLogin(password, currentChallengeSnapshot);
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(session);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Falha na autenticação pós-quântica.'
      );
      void loadStatus(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  const isSetupMode = authStatus ? !authStatus.configured : false;

  return (
    <div className="min-h-screen w-full flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="h-14 shrink-0 flex items-center justify-between px-4 sm:px-6 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/90 dark:bg-slate-950/90">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg bg-teal-700 dark:bg-teal-600 text-white flex items-center justify-center shrink-0">
            <Lock className="h-3.5 w-3.5" />
          </div>
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
            OpenChat
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={
            effectiveTheme === 'dark'
              ? 'Alternar para tema claro'
              : 'Alternar para tema escuro'
          }
          title={effectiveTheme === 'dark' ? 'Tema claro' : 'Tema escuro'}
          className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          {effectiveTheme === 'dark' ? (
            <Sun className="h-4 w-4" />
          ) : (
            <Moon className="h-4 w-4" />
          )}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-sm">
          {isLoadingStatus ? (
            <div className="py-10 text-center space-y-3">
              <div className="mx-auto h-10 w-10 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-400 flex items-center justify-center">
                <ShieldCheck className="h-5 w-5 animate-pulse" />
              </div>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Preparando handshake pós-quântico...
              </p>
            </div>
          ) : statusError ? (
            <div className="space-y-4">
              <div className="space-y-1">
                <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                  Servidor indisponível
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {statusError}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadStatus(true)}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 text-white px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Tentar novamente</span>
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              <div className="space-y-1.5">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-400 mb-1">
                  {isSetupMode ? (
                    <KeyRound className="h-5 w-5" />
                  ) : (
                    <Lock className="h-5 w-5" />
                  )}
                </div>
                <h1 className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                  {isSetupMode ? 'Definir senha de acesso' : 'Entrar no OpenChat'}
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {isSetupMode
                    ? 'Configuração inicial: escolha uma senha única para proteger sua instância contra acessos externos.'
                    : 'Digite sua senha para desbloquear suas conversas e ferramentas.'}
                </p>
              </div>

              {notice && (
                <div
                  role="status"
                  className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:text-amber-200"
                >
                  {notice}
                </div>
              )}

              <div className="space-y-3.5">
                <div>
                  <label
                    htmlFor="owner-access-password"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    {isSetupMode ? 'Nova senha (mín. 8 caracteres)' : 'Senha'}
                  </label>
                  <div className="relative">
                    <input
                      id="owner-access-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      maxLength={512}
                      onKeyDown={handlePasswordKeyCheck}
                      onKeyUp={handlePasswordKeyCheck}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (formError) setFormError(null);
                      }}
                      autoComplete={isSetupMode ? 'new-password' : 'current-password'}
                      autoFocus
                      disabled={isSubmitting}
                      placeholder={
                        isSetupMode
                          ? 'Crie uma senha forte'
                          : 'Digite sua senha de acesso'
                      }
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 pr-10 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700 dark:focus:border-teal-500 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  {capsLockOn && (
                    <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                      Caps Lock ativado.
                    </p>
                  )}
                </div>

                {isSetupMode && (
                  <div>
                    <label
                      htmlFor="owner-access-password-confirm"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Confirmar senha
                    </label>
                    <input
                      id="owner-access-password-confirm"
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      maxLength={512}
                      onKeyDown={handlePasswordKeyCheck}
                      onKeyUp={handlePasswordKeyCheck}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (formError) setFormError(null);
                      }}
                      autoComplete="new-password"
                      disabled={isSubmitting}
                      placeholder="Repita a senha"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700 dark:focus:border-teal-500 disabled:opacity-60"
                    />
                    {confirmPassword.length > 0 && (
                      <p
                        className={`mt-1 text-[11px] font-medium ${
                          password === confirmPassword
                            ? 'text-teal-700 dark:text-teal-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {password === confirmPassword
                          ? 'As senhas conferem.'
                          : 'Aguardando confirmação idêntica...'}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {formError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:text-rose-200"
                >
                  {formError}
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 text-white px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
              >
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>
                  {isSubmitting
                    ? isSetupMode
                      ? 'Protegendo e entrando...'
                      : 'Desbloqueando...'
                    : isSetupMode
                      ? 'Definir senha e entrar'
                      : 'Entrar'}
                </span>
              </button>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-[10.5px] sm:text-[11px] font-mono leading-relaxed text-slate-500 dark:text-slate-400">
                ML-KEM-768 · AES-256-GCM · ML-DSA-87 · scrypt
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
