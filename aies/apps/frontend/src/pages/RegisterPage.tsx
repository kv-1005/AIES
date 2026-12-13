import type { AuthResponse } from '@aies/shared-types';
import { AlertCircle, CheckCircle2, Eye, EyeOff, ShieldCheck, UserPlus } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { ApiClientError, registerUser } from '../services/api';
import {
  evaluatePasswordRules,
  validateRegisterInput,
  type RegisterFieldErrors,
} from '../utils/authValidation';

export interface RegisterPageProps {
  onSuccess: (auth: AuthResponse) => void;
  onSwitchToLogin: () => void;
}

export function RegisterPage({ onSuccess, onSwitchToLogin }: RegisterPageProps) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<RegisterFieldErrors>({});
  const [formError, setFormError] = useState<{ code?: string; message: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const passwordRules = useMemo(() => evaluatePasswordRules(password), [password]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const errors = validateRegisterInput({
      displayName,
      email,
      password,
      confirmPassword,
    });
    setFieldErrors(errors);

    if (Object.keys(errors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      const auth = await registerUser({ displayName, email, password });
      // Clear sensitive password fields from component state immediately on success
      setPassword('');
      setConfirmPassword('');
      onSuccess(auth);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'EMAIL_ALREADY_REGISTERED' || err.status === 409) {
          setFormError({
            code: 'EMAIL_ALREADY_REGISTERED',
            message: 'An AIES account with this email already exists. Sign in to continue or use another email.',
          });
        } else if (err.code === 'RATE_LIMITED' || err.status === 429) {
          setFormError({
            code: 'RATE_LIMITED',
            message: 'Too many registration attempts. Please wait a minute and try again.',
          });
        } else {
          setFormError({ code: err.code, message: err.message });
        }
      } else {
        setFormError({
          message:
            err instanceof Error
              ? `Unable to reach AIES authentication service: ${err.message}`
              : 'Unable to complete registration right now.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="register-heading"
      className="max-w-lg mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-6 sm:p-8 shadow-sm space-y-6"
    >
      <div className="space-y-1.5">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
          <UserPlus className="h-4 w-4" />
          <span>AIES Account Registration</span>
        </div>
        <h2 id="register-heading" className="text-2xl font-bold tracking-tight">
          Create your AIES account
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Your credentials work for both the AIES dashboard and Amazon Alexa OAuth 2.0 Account Linking.
        </p>
      </div>

      {formError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-sm text-rose-700 dark:text-rose-300 flex items-start gap-2.5"
        >
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
          <div className="space-y-1.5">
            <p>{formError.message}</p>
            {formError.code === 'EMAIL_ALREADY_REGISTERED' && (
              <button
                type="button"
                onClick={onSwitchToLogin}
                className="text-xs font-semibold underline underline-offset-2 hover:text-rose-900 dark:hover:text-rose-100"
              >
                Go to Sign In
              </button>
            )}
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div>
          <label htmlFor="register-display-name" className="block text-sm font-medium mb-1.5">
            Display Name
          </label>
          <input
            id="register-display-name"
            name="displayName"
            type="text"
            autoComplete="name"
            required
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (fieldErrors.displayName) {
                setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
              }
            }}
            placeholder="Alex Rivera"
            aria-invalid={Boolean(fieldErrors.displayName)}
            aria-describedby={fieldErrors.displayName ? 'register-display-name-error' : undefined}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
          {fieldErrors.displayName && (
            <p id="register-display-name-error" className="mt-1 text-xs text-rose-600 dark:text-rose-400">
              {fieldErrors.displayName}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="register-email" className="block text-sm font-medium mb-1.5">
            Email Address
          </label>
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (fieldErrors.email) {
                setFieldErrors((prev) => ({ ...prev, email: undefined }));
              }
            }}
            placeholder="you@example.com"
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
          {fieldErrors.email && (
            <p id="register-email-error" className="mt-1 text-xs text-rose-600 dark:text-rose-400">
              {fieldErrors.email}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="register-password" className="block text-sm font-medium mb-1.5">
            Password
          </label>
          <div className="relative">
            <input
              id="register-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) {
                  setFieldErrors((prev) => ({ ...prev, password: undefined }));
                }
              }}
              placeholder="Minimum 10 characters"
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'register-password-error' : 'register-password-rules'}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 pr-10 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {fieldErrors.password && (
            <p id="register-password-error" className="mt-1 text-xs text-rose-600 dark:text-rose-400">
              {fieldErrors.password}
            </p>
          )}

          <ul
            id="register-password-rules"
            className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs"
            aria-label="Password requirements"
          >
            {passwordRules.map((rule) => (
              <li
                key={rule.id}
                className={`inline-flex items-center gap-1.5 ${
                  rule.met ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{rule.label}</span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <label htmlFor="register-confirm-password" className="block text-sm font-medium mb-1.5">
            Confirm Password
          </label>
          <input
            id="register-confirm-password"
            name="confirmPassword"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (fieldErrors.confirmPassword) {
                setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
              }
            }}
            placeholder="Re-enter your password"
            aria-invalid={Boolean(fieldErrors.confirmPassword)}
            aria-describedby={fieldErrors.confirmPassword ? 'register-confirm-password-error' : undefined}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
          {fieldErrors.confirmPassword && (
            <p id="register-confirm-password-error" className="mt-1 text-xs text-rose-600 dark:text-rose-400">
              {fieldErrors.confirmPassword}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm py-2.5 px-4 transition-colors"
        >
          {submitting ? 'Creating account...' : 'Create Account'}
        </button>
      </form>

      <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-3.5 text-xs text-slate-600 dark:text-slate-300 flex items-start gap-2.5">
        <ShieldCheck className="h-4 w-4 text-indigo-500 mt-0.5 shrink-0" />
        <p>
          Passwords are salted and hashed with scrypt on the backend. Once registered, use the same email
          and password when linking your Amazon Echo via Alexa Account Linking (OAuth 2.0 + PKCE S256).
        </p>
      </div>

      <p className="text-center text-sm text-slate-600 dark:text-slate-400">
        Already have an account?{' '}
        <button
          type="button"
          onClick={onSwitchToLogin}
          className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
        >
          Sign in
        </button>
      </p>
    </section>
  );
}
