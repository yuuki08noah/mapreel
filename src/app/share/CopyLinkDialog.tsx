import { useState } from 'react';
import { useMessages } from '../../i18n';
import { Button, Dialog } from '../ui';
import { shareMessages } from './messages';
import { copyText } from './shareFilm';
import './share.css';

interface CopyLinkDialogProps {
  /** The link to hand over, or null while there is nothing to show. */
  url: string | null;
  /** What to do with the link once it is copied. */
  hint: string;
  onClose: () => void;
}

/** Last resort where neither the share sheet nor the clipboard could be reached: the link itself, to copy by hand. */
export function CopyLinkDialog({ url, hint, onClose }: CopyLinkDialogProps) {
  const copy = useMessages(shareMessages);
  const [copied, setCopied] = useState(false);
  if (url === null) return null;
  const close = () => {
    setCopied(false);
    onClose();
  };
  return (
    <Dialog
      open
      size="sm"
      title={copy.copyLinkTitle}
      onClose={close}
      footer={
        <Button variant="primary" icon={copied ? 'check' : 'link'} onClick={() => void copyText(url).then(setCopied)}>
          {copied ? copy.copied : copy.copy}
        </Button>
      }
    >
      <p className="copy-link__hint">{hint}</p>
      <input
        className="copy-link__url"
        aria-label={copy.filmLinkLabel}
        readOnly
        value={url}
        data-autofocus
        onFocus={(event) => event.currentTarget.select()}
      />
    </Dialog>
  );
}
