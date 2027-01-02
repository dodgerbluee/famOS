import { MoneyInput } from '../ui/MoneyInput';
import { useState } from 'react';
import { useToday } from '../../hooks/useNow';
import { addDaysInTimezone, formatDate, fromDateKey, getDateKey, useTimezone } from '../../lib/timezone';
import { api, type ChoreTemplate, type FamilyMember } from '../../api/client';
import { parseMoney } from '../../lib/money';
import { tinted } from '../../lib/tinted';
import { FormDialog } from '../ui/FormDialog';
import { Select } from '../ui/Select';

const CHORE_ICONS = ['📋', '🧹', '🛏️', '🧽', '🗑️', '🐕', '🍽️', '📚', '🧺', '🪴', '🚿', '🚽', '🪥'];

const EVERY_DAY = '0123456';
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function ChoreForm({
  kids, pausedKids, editingTemplate, currencyName, onSave, onClose,
}: {
  kids: FamilyMember[];
  pausedKids: FamilyMember[];
  editingTemplate?: ChoreTemplate;
  currencyName: string;
  onSave: () => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(editingTemplate?.title || '');
  const [icon, setIcon] = useState(editingTemplate?.icon || '📋');
  const [assignedMembers, setAssignedMembers] = useState<string[]>(
    editingTemplate?.configuredMembers ?? editingTemplate?.assignedMembers ?? kids.map((k) => k.id)
  );
  const [recurrence, setRecurrence] = useState(editingTemplate?.recurrence || 'daily');
  const [weekdays, setWeekdays] = useState(editingTemplate?.weekdays || EVERY_DAY);
  const timezone = useTimezone();
  const today = useToday();
  // Seven days from today, so each weekday has its next date.
  const nextDays = Array.from({ length: 7 }, (_, days) => getDateKey(addDaysInTimezone(fromDateKey(today, timezone), days, timezone), timezone));
  const [firstDay, setFirstDay] = useState(editingTemplate ? '' : today);
  const [reward, setReward] = useState(editingTemplate?.rewardAmount ? (editingTemplate.rewardAmount / 100).toFixed(2) : '');

  const toggleMember = (id: string) => {
    setAssignedMembers((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]
    );
  };

  const allSelected = kids.length > 0 && kids.every((k) => assignedMembers.includes(k.id));
  const pausedAssignees = pausedKids.filter(kid => assignedMembers.includes(kid.id));

  const save = async () => {
    const body = {
      title: title.trim(),
      icon,
      assignedMembers,
      recurrence,
      weekdays: recurrence === 'daily' && weekdays !== EVERY_DAY ? weekdays : '',
      firstDay: recurrence === 'weekly' || recurrence === 'once' ? firstDay : '',
      rewardAmount: Math.max(0, parseMoney(reward)),
    };
    if (editingTemplate) await api.put(`/api/chore-templates/${editingTemplate.id}`, body);
    else await api.post('/api/chore-templates', body);
    onSave();
  };

  return (
    <FormDialog
      title={editingTemplate ? `Edit ${editingTemplate.title}` : 'Add a chore'}
      action={editingTemplate ? 'Save' : 'Add chore'}
      canSave={Boolean(title.trim()) && assignedMembers.length > 0}
      save={save}
      remove={editingTemplate && {
        action: 'Remove', title: `Remove ${editingTemplate.title}?`, message: 'It disappears for everyone it is assigned to. Cash already earned stays.',
        run: async () => { await api.delete(`/api/chore-templates/${encodeURIComponent(editingTemplate.id)}`); onSave(); },
      }}
      onClose={onClose}
    >
      <label className="hz-field">Title<input className="hz-input" required value={title} placeholder="Make your bed" onChange={(e) => setTitle(e.target.value)} /></label>

      <div>
        <p className="mb-1 block text-ink-muted">Icon</p>
        <div className="flex flex-wrap gap-2">
          {CHORE_ICONS.map((i) => (
            <button
              key={i}
              type="button"
              onClick={() => setIcon(i)}
              aria-label={i === '🚽' ? 'Toilet' : i}
              aria-pressed={i === icon}
              className={`size-11 rounded-lg text-lg flex items-center justify-center transition-colors ${
                icon === i ? 'bg-brand-soft/20 ring-1 ring-brand-soft' : 'bg-panel-raised'
              }`}
            >
              {i}
            </button>
          ))}
        </div>
      </div>

      <label className="block text-sm text-ink-muted">
        Custom emoji
        <input value={icon} maxLength={16} onChange={event => setIcon(event.target.value)} className="hz-input ms-2 inline-block w-24" />
      </label>

      <div>
        <p className="mb-1 block text-ink-muted">Assign to</p>
        <p className="mb-2 text-xs text-ink-muted">Select multiple kids to create one shared chore. Each kid checks off their own turn.</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setAssignedMembers([...pausedAssignees.map(kid => kid.id), ...(allSelected ? [] : kids.map(kid => kid.id))])}
            aria-pressed={allSelected}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors min-h-[44px] ${
              allSelected ? 'bg-brand-soft/20 text-brand-soft ring-1 ring-brand-soft' : 'bg-panel-raised text-ink-muted'
            }`}
          >
            All participating kids
          </button>
          {kids.map((kid) => (
            <button
              key={kid.id}
              type="button"
              aria-pressed={assignedMembers.includes(kid.id)}
              onClick={() => toggleMember(kid.id)}
              className="px-3 py-1.5 rounded-lg text-sm font-medium transition-colors min-h-[44px]"
              style={{
                backgroundColor: assignedMembers.includes(kid.id) ? kid.color + '33' : undefined,
                color: assignedMembers.includes(kid.id) ? tinted(kid.color) : undefined,
                border: assignedMembers.includes(kid.id) ? `1px solid ${kid.color}` : undefined,
              }}
            >
              {kid.name}
            </button>
          ))}
        </div>
        {pausedAssignees.length > 0 && <p className="mt-2 text-xs text-ink-muted">Paused assignments kept for {pausedAssignees.map(kid => kid.name).join(', ')}.</p>}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <p className="mb-1 block text-ink-muted">Frequency</p>
          <Select
            aria-label="Frequency"
            value={recurrence}
            onValueChange={(value) => setRecurrence(value)}
            className="hz-input"
          >
            {editingTemplate?.recurrence === 'custom' && <option value="custom">{editingTemplate.scheduleLabel || 'Keep existing schedule'}</option>}
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="once">One-time</option>
          </Select>
        </div>
        {recurrence === 'daily' && (
          <fieldset className="md:col-span-2 md:order-last">
            <legend className="mb-1 text-ink-muted">On these days</legend>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((name, day) => {
                const on = weekdays.includes(String(day));
                return (
                  <button key={name} type="button" className="hz-button" title={name} aria-pressed={on} disabled={on && weekdays.length === 1}
                    onClick={() => setWeekdays([...EVERY_DAY].filter((one) => (one === String(day)) !== weekdays.includes(one)).join(''))}>{name.slice(0, 3)}</button>
                );
              })}
            </div>
          </fieldset>
        )}
        {recurrence === 'weekly' && (
          <div>
            <p className="mb-1 block text-ink-muted">Day of the week</p>
            <Select aria-label="Day of the week" value={firstDay} onValueChange={setFirstDay} className="hz-input">
              {editingTemplate && <option value="">Same as now</option>}
              {nextDays.map((day) => <option key={day} value={day}>{formatDate(fromDateKey(day, timezone), timezone, { weekday: 'long' })}</option>)}
            </Select>
            <p className="mt-1 text-xs text-ink-muted">It comes up on this day and stays on the list until it is done.</p>
          </div>
        )}
        {recurrence === 'once' && (
          <label className="hz-field">Due
            <input type="date" className="hz-input" min={today} value={firstDay} onChange={(event) => setFirstDay(event.target.value)} />
          </label>
        )}
        <div>
          <label htmlFor="chore-reward" className="mb-1 block text-ink-muted">Reward in {currencyName} (optional)</label>
          <div>
            <MoneyInput
              id="chore-reward"
              placeholder="None"
              value={reward}
              onChange={(e) => setReward(e.target.value)}
              className="hz-input"
            />
          </div>
        </div>
      </div>
    </FormDialog>
  );
}
