import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, AlertTriangle, X } from 'lucide-react';
import type { ToastItem } from '../../types';

interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface ToastContextValue {
  notify: (toast: Omit<ToastItem, 'id'>) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{
    options: ConfirmOptions;
    resolve: (value: boolean) => void;
  } | null>(null);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback((toast: Omit<ToastItem, 'id'>) => {
    const id = crypto.randomUUID();
    // At most 3 toasts visible: a 4th drops the oldest.
    setToasts((prev) => [...prev.slice(-2), { ...toast, id }]);
    // Action toasts (e.g. Undo) auto-dismiss after 10 s; other toasts keep their timing.
    const duration = toast.action ? 10000 : toast.type === 'error' ? 7000 : 4200;
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, duration);
  }, []);

  const confirm = useCallback((options: ConfirmOptions): Promise<boolean> => {
    return new Promise((resolve) => {
      setConfirmState({ options, resolve });
    });
  }, []);

  const handleConfirmResult = (result: boolean) => {
    if (confirmState) {
      confirmState.resolve(result);
      setConfirmState(null);
    }
  };

  return (
    <ToastContext.Provider value={{ notify, confirm }}>
      {children}

      <div
        aria-live="polite"
        className="pointer-events-none fixed top-4 right-4 z-[90] flex max-w-sm flex-col gap-2 safe-pt safe-pr"
      >
        {toasts.map((t) => {
          const Icon =
            t.type === 'error'
              ? AlertCircle
              : t.type === 'success'
                ? CheckCircle2
                : t.type === 'warning'
                  ? AlertTriangle
                  : Info;
          const borderClass =
            t.type === 'error'
              ? 'border-[#C83E4D]/60 bg-[#1B1316]'
              : t.type === 'success'
                ? 'border-emerald-700/60 bg-[#121A16]'
                : t.type === 'warning'
                  ? 'border-[#D99B3E]/60 bg-[#1B1812]'
                  : 'border-[#2E2E38] bg-[#16161B]';
          const iconClass =
            t.type === 'error'
              ? 'text-[#E36574]'
              : t.type === 'success'
                ? 'text-emerald-400'
                : t.type === 'warning'
                  ? 'text-[#D99B3E]'
                  : 'text-[#CFCBC0]';

          return (
            <div
              key={t.id}
              role="status"
              className={`pointer-events-auto flex items-start gap-3 rounded-lg border px-3.5 py-3 shadow-xl ${borderClass}`}
            >
              <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[#ECEAE4]">{t.title}</p>
                {t.description && (
                  <p className="mt-0.5 text-xs leading-relaxed text-[#9C988D] break-words">
                    {t.description}
                  </p>
                )}
                {t.action && (
                  <button
                    type="button"
                    onClick={() => {
                      t.action!.onClick();
                      dismiss(t.id);
                    }}
                    className="mt-1.5 rounded-md border border-[#2E2E38] bg-[#1C1C22] px-2 py-1 text-xs font-medium text-[#E5AB52] transition-colors hover:bg-[#25252E]"
                  >
                    {t.action.label}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                aria-label={`Dismiss ${t.title}`}
                className="rounded p-1 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      {confirmState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-xl border border-[#2B2B35] bg-[#141419] p-6 shadow-2xl">
            <h2
              id="confirm-dialog-title"
              className="font-display text-lg font-semibold text-[#ECEAE4]"
            >
              {confirmState.options.title}
            </h2>
            <p className="mt-2 text-sm leading-relaxed whitespace-pre-line text-[#9C988D]">
              {confirmState.options.description}
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => handleConfirmResult(false)}
                data-dialog-cancel
                className="rounded-lg border border-[#2E2E38] bg-[#1C1C22] px-4 py-2 text-sm font-medium text-[#CFCBC0] transition-colors hover:bg-[#25252E] hover:text-[#ECEAE4]"
              >
                {confirmState.options.cancelLabel ?? 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => handleConfirmResult(true)}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                  confirmState.options.destructive
                    ? 'bg-[#C83E4D] text-white hover:bg-[#DC4F5F]'
                    : 'bg-[#D99B3E] text-[#0B0B0D] hover:bg-[#E5AB52]'
                }`}
              >
                {confirmState.options.confirmLabel ?? 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
