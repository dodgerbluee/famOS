import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';

const LONGEST = 8;
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

/** The keys to enter the code of one camera, by touch or from a keyboard. */
export function CameraCode({ camera, onOpen }: { camera: string; onOpen: () => void }) {
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const press = useCallback((key: string) => {
    setProblem('');
    setCode((now) => key === 'back' ? now.slice(0, -1) : (now + key).slice(0, LONGEST));
  }, []);
  const submit = useCallback(async () => {
    if (busy || code.length < 4) return;
    setBusy(true);
    try {
      await api.post(`/api/cameras/${encodeURIComponent(camera)}/open`, { code });
      onOpen();
    } catch (error) {
      setCode('');
      setProblem(error instanceof Error ? error.message : 'Could not check the code. Try again.');
    } finally {
      setBusy(false);
    }
  }, [busy, camera, code, onOpen]);

  useEffect(() => {
    const type = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (/^[0-9]$/.test(event.key)) press(event.key);
      else if (event.key === 'Backspace') press('back');
      // On a button, Enter presses that button.
      else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) void submit();
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', type);
    return () => document.removeEventListener('keydown', type);
  }, [press, submit]);

  return (
    <div className="camera-code">
      <p className="camera-code-dots" aria-label={`${code.length} digits entered`} role="img">{Array.from({ length: Math.max(4, code.length) }, (_, place) => <i key={place} data-on={place < code.length} />)}</p>
      <p role="alert" className="camera-code-problem">{problem}</p>
      <div className="camera-code-keys">
        {KEYS.map((key) => <button key={key} type="button" className="hz-button" disabled={busy} onClick={() => press(key)}>{key}</button>)}
        <button type="button" className="hz-button" disabled={busy || !code} aria-label="Delete the last digit" onClick={() => press('back')}>⌫</button>
        <button type="button" className="hz-button" disabled={busy} onClick={() => press('0')}>0</button>
        <button type="button" className="hz-button hz-button--primary" disabled={busy || code.length < 4} onClick={() => void submit()}>Open</button>
      </div>
    </div>
  );
}
