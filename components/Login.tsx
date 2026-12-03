import React, { useState } from 'react';
import { signInWithGoogle } from '../services/auth';

interface LoginProps {
  onGuestEnter: () => void;
}

export const Login: React.FC<LoginProps> = ({ onGuestEnter }) => {
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleGoogle = async () => {
    setBusy(true);
    setAuthError(null);
    const { error } = await signInWithGoogle();
    setBusy(false);
    if (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setAuthError(msg || 'Sign-in failed. Please try again.');
    }
  };

  return (
    <div className="app-shell min-h-screen bg-[#FAFAF9] md:bg-[#EFEFEC] flex items-center justify-center px-5 py-10">
      <div className="w-full max-w-[380px] bg-[#FAFAF9] md:border md:border-[#E4E4E0] md:rounded-[20px] md:p-8 md:shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div className="mb-10">
          <div className="flex items-center gap-2 mb-8">
            <div
              className="w-5 h-5 rounded-[6px] bg-[#0B0B0C] flex items-center justify-center"
              aria-hidden="true"
            >
              <div className="w-2 h-2 rounded-full bg-[#FAFAF9]" />
            </div>
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-[#0B0B0C]">
              Cashflow
            </span>
          </div>
          <h1 className="text-[32px] font-medium tracking-[-0.035em] leading-[1.12] text-[#0B0B0C]">
            Your money, clearly.
          </h1>
          <p className="mt-2.5 text-[14px] leading-[1.5] text-[#71717A]">
            Private household finance tracking synced across your devices.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={handleGoogle}
            disabled={busy}
            className="w-full h-12 px-4 flex items-center justify-center gap-3 rounded-[12px] border border-[#E4E4E0]
              bg-white text-[#0B0B0C] text-[14px] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]
              hover:bg-[#F5F5F3] transition-colors cursor-pointer disabled:opacity-50"
          >
            <svg className="w-[18px] h-[18px] flex-none" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.26.81-.58z" />
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
            </svg>
            {busy ? 'Signing in…' : 'Continue with Google'}
          </button>

          {authError && (
            <p role="alert" className="text-[12px] font-medium text-[#DC2626] break-words">
              {authError}
            </p>
          )}

          <div className="flex items-center gap-3 py-1">
            <span className="flex-1 h-px bg-[#EAEAE7]" />
            <span className="text-[11px] font-medium tracking-[0.06em] uppercase text-[#A1A1AA]">
              or
            </span>
            <span className="flex-1 h-px bg-[#EAEAE7]" />
          </div>

          <button
            type="button"
            onClick={onGuestEnter}
            className="w-full min-h-11 border-0 bg-transparent text-[13px] text-[#71717A] hover:text-[#0B0B0C] hover:underline underline-offset-2 transition-colors cursor-pointer"
          >
            Continue as Guest (local only)
          </button>
        </div>
      </div>
    </div>
  );
};
