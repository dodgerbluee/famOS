import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import type { SettingsDraft } from '../../../hooks/useSettingsDraft';
import { LoadError, LoadingRows } from '../../ui/States';

export interface TestResult {
  ok: boolean;
  msg: string;
}

export function SettingsForm({ title, intro, draft, test, children }: {
  title: string;
  intro?: ReactNode;
  draft: SettingsDraft;
  /** Runs after saving, and says whether the service answers. */
  test?: () => Promise<TestResult>;
  children: ReactNode;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  if (draft.error && !draft.ready) return <LoadError what="these settings" onRetry={draft.refetch} />;
  if (!draft.ready) return <LoadingRows label="Loading settings" />;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setResult(null);
    void draft.save();
  };
  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      if (await draft.save()) setResult(await test!());
    } catch (err) {
      setResult({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <div>
        <h3 className="text-lg font-semibold">{title}</h3>
        {intro && <p className="mt-1 text-sm text-ink-muted">{intro}</p>}
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="hz-button hz-button--primary" disabled={!draft.dirty || draft.saving}>{draft.saving ? 'Saving…' : 'Save'}</button>
        {test && <button type="button" className="hz-button" disabled={testing || draft.saving} onClick={() => void runTest()}>{testing ? 'Testing…' : draft.dirty ? 'Save and test' : 'Test connection'}</button>}
        <p role="status" className={`text-sm ${result?.ok ? 'text-positive' : 'text-negative'}`}>{result?.msg}</p>
      </div>
    </form>
  );
}

export function SettingField({ draft, name, label, help, ...input }: {
  draft: SettingsDraft;
  name: string;
  label: string;
  help?: string;
} & Pick<InputHTMLAttributes<HTMLInputElement>, 'type' | 'placeholder' | 'autoComplete' | 'inputMode' | 'min' | 'max'>) {
  return (
    <label className="hz-field">{label}
      <input className="hz-input" autoComplete="off" {...input} value={draft.value(name)} onChange={(event) => draft.change(name, event.target.value)} />
      {help && <span className="text-xs">{help}</span>}
    </label>
  );
}
