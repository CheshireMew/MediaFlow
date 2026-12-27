import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '../../utils/toast';
import { X, CheckCircle, AlertCircle, Info, AlertTriangle } from 'lucide-react';
import {
  subscribePersistenceHealth,
  type PersistenceFailureScope,
} from '../../services/persistence/persistenceHealth';

interface ToastItem {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info' | 'warning';
}

let nextToastId = 1;

export function ToastContainer() {
  const { t } = useTranslation('common');
  const translateRef = useRef(t);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef(new Map<number, number>());

  useEffect(() => {
    translateRef.current = t;
  }, [t]);

  useEffect(() => {
    const timers = timersRef.current;
    const cleanup = toast.subscribe(({ message, type, duration = 3000 }) => {
      const id = nextToastId++;
      setToasts(prev => [
        ...prev.filter(item => item.message !== message || item.type !== type),
        { id, message, type },
      ]);

      const timer = window.setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== id));
        timers.delete(id);
      }, duration);
      timers.set(id, timer);
    });

    return () => {
      cleanup();
      timers.forEach(timer => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  useEffect(() => {
    const failureKeys: Record<PersistenceFailureScope, string> = {
      'workspace-capacity': 'persistence.workspaceCapacity',
      'workspace-read': 'persistence.workspaceReadFailed',
      'workspace-write': 'persistence.workspaceWriteFailed',
      'preferences-write': 'persistence.preferencesWriteFailed',
    };

    return subscribePersistenceHealth((event) => {
      if (event.status === 'failed') {
        toast.error(translateRef.current(failureKeys[event.scope]), 10_000);
        return;
      }
      toast.success(translateRef.current('persistence.recovered'), 5_000);
    });
  }, []);

  const removeToast = (id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timersRef.current.delete(id);
    setToasts(prev => prev.filter(t => t.id !== id));
  };

  const getIcon = (type: string) => {
    switch (type) {
        case 'success': return <CheckCircle size={18} />;
        case 'error': return <AlertCircle size={18} />;
        case 'warning': return <AlertTriangle size={18} />;
        default: return <Info size={18} />;
    }
  };

  if (!toasts.length) return null;
  const current = toasts.find(item => item.type === "error") ?? toasts[toasts.length - 1];
  return (
    <div className="app-notice" data-tone={current.type} role={current.type === "error" ? "alert" : "status"}>
      <span className="shrink-0" aria-hidden="true">{getIcon(current.type)}</span>
      <p className="min-w-0 flex-1 overflow-y-auto max-h-full [overflow-wrap:anywhere] text-[13px] leading-4" title={current.message}>
        {current.message}
      </p>
      <button type="button" aria-label={t("close")} onClick={() => removeToast(current.id)}
        className="grid size-7 shrink-0 place-items-center rounded-lg hover:bg-white/10">
        <X size={16} />
      </button>
    </div>
  );
}
