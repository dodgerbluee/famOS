import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { SAVED_SECRET, type SettingsDraft } from '../../../hooks/useSettingsDraft';
import { toast } from '../../../lib/toast';
import { FormDialog } from '../../ui/FormDialog';
import { SecretInput } from '../../ui/SecretInput';
import { LoadError, LoadingRows } from '../../ui/States';

export interface TestResult {
  ok: boolean;
  msg: string;
}

export function TestMessage({ result }: { result: TestResult | null }) {
  return <p role="status" className={`${result?.ok ? 'text-positive' : 'text-negative'} [overflow-wrap:anywhere] empty:hidden`}>{result?.msg}</p>;
}

/** Settings of one thing, saved together. */
export function SettingsDialog({ title, description, draft, test, disconnect, onClose, children }: {
  title: string;
  description?: ReactNode;
  draft: SettingsDraft;
  /** Runs after saving, and says whether the service answers. */
  test?: () => Promise<TestResult>;
  disconnect?: { action: string; title: string; message: string; run: () => Promise<unknown> };
  onClose: () => void;
  children: ReactNode;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      await draft.save();
      setResult(await test!());
    } catch (err) {
      setResult({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' });
    } finally {
      setTesting(false);
    }
  };
  return (
    <FormDialog
      title={title}
      description={description}
      canSave={draft.ready && !testing}
      save={async () => { await draft.save(); toast('Saved', 'success'); }}
      remove={disconnect}
      extra={test && <button type="button" className="hz-button me-auto" disabled={testing || !draft.ready} onClick={() => void runTest()}>{testing ? 'Testing…' : draft.dirty ? 'Save and test' : 'Test connection'}</button>}
      onClose={onClose}
    >
      {draft.ready ? children : draft.error ? <LoadError what="these settings" onRetry={draft.refetch} /> : <LoadingRows label="Loading settings" />}
      {test && <TestMessage result={result} />}
    </FormDialog>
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
