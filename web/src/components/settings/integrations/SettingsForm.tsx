import { useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { SAVED_SECRET, type SettingsDraft } from '../../../hooks/useSettingsDraft';
import { askConfirm } from '../../../lib/confirm';
import { toast } from '../../../lib/toast';
import { useUnsavedForm } from '../../../lib/unsaved';
import { SecretInput } from '../../ui/SecretInput';
import { Badge, Section } from '../../ui/SettingRow';
import { LoadError, LoadingRows } from '../../ui/States';

export interface TestResult {
  ok: boolean;
  msg: string;
}

export function TestMessage({ result }: { result: TestResult | null }) {
  return <p role="status" className={`${result?.ok ? 'text-positive' : 'text-negative'} [overflow-wrap:anywhere] empty:hidden`}>{result?.msg}</p>;
}

/** Settings of one service on its own page, saved together. */
export function SettingsForm({ title, about, on, draft, test, disconnect, children }: {
  title: string;
  about: ReactNode;
  /** It is set up. */
  on: boolean;
  draft: SettingsDraft;
  /** Runs after saving, and says whether the service answers. */
  test?: () => Promise<TestResult>;
  disconnect?: { title: string; message: string; run: () => Promise<unknown> };
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'disconnect' | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  useUnsavedForm(draft.dirty);

  const run = async (what: NonNullable<typeof busy>, work: () => Promise<TestResult | null>) => {
    setBusy(what);
    setResult(null);
    try {
      setResult(await work());
    } catch (err) {
      setResult({ ok: false, msg: err instanceof Error && err.message ? err.message : 'That did not work. Try again.' });
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    await draft.save();
    toast('Saved', 'success');
    return null;
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && draft.dirty) void run('save', save);
  };
  const runTest = () => {
    if (form.current?.reportValidity()) void run('test', async () => { await draft.save(); return test!(); });
  };
  const askDisconnect = async () => {
    if (!disconnect || !await askConfirm(disconnect.title, 'Disconnect', { message: disconnect.message })) return;
    void run('disconnect', async () => { await disconnect.run(); draft.reset(); return null; });
  };

  return (
    <Section title={title} intro={about} badge={draft.ready && <Badge status={result && !result.ok ? 'error' : on ? 'on' : 'off'} />}>
      {!draft.ready && (draft.error ? <LoadError what={title} onRetry={draft.refetch} /> : <LoadingRows label={`Loading ${title}`} />)}
      {draft.ready && (
        <form ref={form} onSubmit={submit}>
          <fieldset disabled={busy !== null} className="min-w-0 space-y-4">{children}</fieldset>
          <div className="mt-4"><TestMessage result={result} /></div>
          <div className="hz-form-actions">
            <button type="submit" className="hz-button hz-button--primary" disabled={busy !== null || !draft.dirty}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
            {test && <button type="button" className="hz-button" disabled={busy !== null || (!on && !draft.dirty)} onClick={runTest}>{busy === 'test' ? 'Testing…' : draft.dirty ? 'Save and test' : 'Test connection'}</button>}
            {disconnect && <button type="button" className="hz-button hz-button--ghost ms-auto text-negative" disabled={busy !== null} onClick={() => void askDisconnect()}>Disconnect</button>}
          </div>
        </form>
      )}
    </Section>
  );
}

export function SettingField({ draft, name, label, help, ...input }: {
  draft: SettingsDraft;
  name: string;
  label: string;
  help?: string;
} & Pick<InputHTMLAttributes<HTMLInputElement>, 'type' | 'placeholder' | 'autoComplete' | 'inputMode' | 'min' | 'max'>) {
  if (input.type === 'password') {
    const saved = draft.saved(name) === SAVED_SECRET;
    const value = draft.value(name);
    return <SecretInput label={label} help={help} saved={saved} value={value === SAVED_SECRET ? '' : value} onChange={(next) => draft.change(name, next || (saved ? SAVED_SECRET : ''))} onRemove={() => draft.change(name, '')} />;
  }
  return (
    <label className="hz-field">{label}
      <input className="hz-input" autoComplete="off" {...input} value={draft.value(name)} onChange={(event) => draft.change(name, event.target.value)} />
      {help && <span>{help}</span>}
    </label>
  );
}
