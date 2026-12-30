import { useId, useState } from 'react';
import { copyText } from '../../lib/copyText';
import { toast } from '../../lib/toast';

/** A link that can be read and selected, for when copying is not allowed. */
export function CopyLink({ link, label }: { link: string; label: string }) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!(await copyText(link))) {
      toast('This browser does not allow copying. Select the link instead.', 'info');
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="hz-field">
      <label htmlFor={id}>{label}</label>
      <div className="flex gap-2">
        <input id={id} readOnly className="hz-input min-w-0 flex-1" value={link} onFocus={(event) => event.target.select()} />
        <button type="button" className="hz-button shrink-0" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </div>
  );
}
