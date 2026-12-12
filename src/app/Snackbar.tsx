import { useMessages } from '../i18n';
import { appMessages } from './messages';
import { IconButton } from './ui';

interface SnackbarProps {
  message: string;
  tone?: 'neutral' | 'danger';
  actionLabel?: string;
  onAction?: () => void;
  onDismiss: () => void;
}

export function Snackbar({ message, tone = 'neutral', actionLabel, onAction, onDismiss }: SnackbarProps) {
  const t = useMessages(appMessages);
  return (
    <div className="snackbar" data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="snackbar__message">{message}</span>
      {actionLabel && onAction ? (
        <button type="button" className="snackbar__action" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
      <IconButton label={t.close} icon="close" onClick={onDismiss} />
    </div>
  );
}
