import { MoneyInput } from '../ui/MoneyInput';
import { display } from '../../lib/display';
import { useState, type FormEvent } from 'react';
import { api, type CashGoal } from '../../api/client';
import { formatMoney, parseMoney } from '../../lib/money';
import { Dialog } from '../ui/Dialog';
import { refreshCash } from './useCash';

const IDEAS = ['🎯', '🚲', '🎮', '🧸', '👟', '🎨', '📚', '⚽', '🎧', '🛹', '🎢', '🐶'];

export function GoalProgress({ goal, balance }: { goal: CashGoal; balance: number }) {
  const ready = balance >= goal.target;
  const percent = Math.min(100, Math.max(0, Math.floor((balance / goal.target) * 100)));
  return (
    <div className="hz-goal" data-ready={ready}>
      <p><span aria-hidden="true">{goal.emoji || '🎯'}</span> <b>{goal.name}</b><span>{ready ? 'Ready! 🎉' : `${formatMoney(goal.target - balance)} to go`}</span></p>
      <div role="progressbar" aria-label={`${goal.name}, ${formatMoney(goal.target)}`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${percent}%` }} /></div>
    </div>
  );
}

export function GoalDialog({ memberId, name: kidName, onClose }: { memberId: string; name: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [emoji, setEmoji] = useState(IDEAS[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.post('/api/sanders-cash/goals', { memberId, name: name.trim(), emoji, target: parseMoney(target) });
      refreshCash();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add this goal.');
      setSaving(false);
    }
  };
  return (
    <Dialog title={`What is ${kidName} saving for?`} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Picture">
          {IDEAS.map((idea) => <button key={idea} type="button" className="hz-button hz-button--square text-xl" aria-pressed={idea === emoji} onClick={() => setEmoji(idea)}>{idea}</button>)}
        </div>
        <label className="hz-field">Goal<input className="hz-input" value={name} maxLength={60} placeholder="New bike" onChange={(event) => setName(event.target.value)} /></label>
        <label className="hz-field">How much ({display().currencySymbol})<MoneyInput className="hz-input" placeholder="25.00" value={target} onChange={(event) => setTarget(event.target.value)} /></label>
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        <button type="submit" className="hz-button hz-button--primary w-full" disabled={saving || !name.trim() || parseMoney(target) <= 0}>{saving ? 'Adding…' : 'Start saving'}</button>
      </form>
    </Dialog>
  );
}
