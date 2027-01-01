import { useEffect, useRef, useState } from 'react';
import { copyText } from '../../lib/copyText';

/** Where the provider sends people back to, shown whole, with a button to copy it. */
export function CallbackAddress({ address }: { address: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    if (!(await copyText(address))) {
      setResult('failed');
      return;
    }
    setResult('copied');
    timer.current = setTimeout(() => setResult(null), 2000);
  };
  return (
    <div className="hz-field">
      <span>Callback address</span>
      <code className="select-all rounded-control border border-border-subtle bg-panel px-3 py-2 text-ink [overflow-wrap:anywhere]">{address}</code>
      <button type="button" className="hz-button hz-button--primary w-full" aria-label="Copy callback address" onClick={() => void copy()}>{result === 'copied' ? '✓ Copied' : 'Copy'}</button>
      <span role="status" className={result === 'failed' ? 'text-negative' : 'sr-only'}>
        {result === 'copied' && 'Callback address copied'}
        {result === 'failed' && 'Could not copy. Select the address and copy it yourself.'}
      </span>
    </div>
  );
}
