import { Select } from '../components/ui/Select';
import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { api, type ChoreTemplate, type FamilyMember } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { usePressHold } from '../hooks/usePressHold';
import { invalidateQueriesWithPrefix } from '../lib/query';
import { Dialog } from '../components/ui/Dialog';
import { RecentActivity } from '../components/chores/RecentActivity';
import { useCurrencyName } from '../hooks/useCurrencyName';

export function Chores() {
  const { user, hasPermission } = useAuth();
  const canEdit = user?.role !== 'kiosk' && hasPermission('chores.manage');
  const [templates, setTemplates] = useState<ChoreTemplate[]>([]);
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [onlyUnfinished, setOnlyUnfinished] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const currencyName = useCurrencyName();

  const kids = members.filter((m) => m.role === 'kid');
  const editingTemplate = templates.find(template => template.id === editingId);
  const closeDialog = () => { setShowForm(false); setEditingId(null); };

  const load = useCallback(() => {
    api.get<ChoreTemplate[]>('/api/chore-templates').then(setTemplates).catch(() => {});
    api.get<FamilyMember[]>('/api/family').then(setMembers).catch(() => {});
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleComplete = (vikunjaTaskId: number) => {
    setActionError('');
    api.post(`/api/tasks/${vikunjaTaskId}/complete`, {}).then(() => { load(); invalidateQueriesWithPrefix('/api/activity'); }).catch((err) => setActionError(err instanceof Error ? err.message : 'Could not complete chore.'));
  };

  const handleUncomplete = (vikunjaTaskId: number) => {
    setActionError('');
    api.post(`/api/tasks/${vikunjaTaskId}/uncomplete`, {}).then(() => { load(); invalidateQueriesWithPrefix('/api/activity'); }).catch((err) => setActionError(err instanceof Error ? err.message : 'Could not update chore.'));
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Remove this chore?')) return;
    try {
      await api.delete(`/api/chore-templates/${id}`);
      closeDialog();
      load();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not remove chore.');
    }
  };

  const isCompletedBy = (tmpl: ChoreTemplate, memberId: string) =>
    tmpl.tasks?.some((t) => t.memberId === memberId && t.done) ?? false;

  const getTaskId = (tmpl: ChoreTemplate, memberId: string) =>
    tmpl.tasks?.find((t) => t.memberId === memberId)?.vikunjaTaskId;

  const sharedTemplates = templates.filter((template) => template.isShared && (
    !onlyUnfinished || kids.some(kid => template.assignedMembers.includes(kid.id) && !isCompletedBy(template, kid.id))
  ));
  const templatesByKid = kids.map((kid) => ({
    kid,
    templates: templates.filter(template => !template.isShared && template.assignedMembers.includes(kid.id) && (
      !onlyUnfinished || !isCompletedBy(template, kid.id)
    )),
  }));
  const visibleCount = sharedTemplates.length + templatesByKid.reduce((n, g) => n + g.templates.length, 0);

  return (
    <div className="space-y-6 p-[var(--page-gutter)]">
      <div className="horizon-page-header flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold text-text-bright">Chores</h1>
          <p className="text-text-dim text-sm mt-0.5">Kid chores. Add them here, or in a kid's Vikunja list. Adult to-dos live on Tasks.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={onlyUnfinished}
            onClick={() => setOnlyUnfinished(value => !value)}
            className="min-h-11 rounded-control border border-border-subtle bg-panel px-3 text-sm font-medium text-ink-muted hover:bg-panel-hover aria-pressed:border-brand/40 aria-pressed:bg-brand/15 aria-pressed:text-brand-soft"
          >
            Only unfinished
          </button>
          <Link to="/chores/activity" className="flex min-h-[44px] items-center rounded-xl border border-border-subtle bg-surface-light px-4 text-sm font-medium text-text-bright hover:bg-surface-lighter">Activity</Link>
          {canEdit && <button
            onClick={() => { setEditingId(null); setShowForm(true); }}
            className="bg-primary-light text-surface px-4 py-2 rounded-xl text-sm font-medium active:scale-95 transition-transform min-h-[44px] shrink-0"
          >
            + Add Chore
          </button>}
        </div>
      </div>

      {actionError && <p className="rounded-control border border-negative/20 bg-negative/10 px-3 py-2 text-sm text-negative">{actionError}</p>}

      <RecentActivity members={kids} kind="chore" />

      {showForm && (canEdit || editingTemplate) && (
        <Dialog title={editingTemplate ? (canEdit ? 'Edit chore' : 'Chore details') : 'New chore'} onClose={closeDialog}>
          {canEdit ? (
            <ChoreForm
              kids={kids}
              editingTemplate={editingTemplate}
              currencyName={currencyName}
              onSave={() => { closeDialog(); load(); }}
              onCancel={closeDialog}
              onDelete={editingTemplate && !editingTemplate.isAdHoc ? () => handleDelete(editingTemplate.id) : undefined}
            />
          ) : editingTemplate && (
            <div className="space-y-2">
              <p className="text-lg font-semibold">{editingTemplate.icon} {editingTemplate.title}</p>
              <p className="text-sm text-ink-muted">{kids.filter(kid => editingTemplate.assignedMembers.includes(kid.id)).map(kid => kid.name).join(', ')}</p>
              {editingTemplate.recurrence && <p className="text-sm capitalize text-ink-muted">{editingTemplate.recurrence}</p>}
              {editingTemplate.rewardAmount > 0 && <p className="text-sm text-positive">{(editingTemplate.rewardAmount / 100).toFixed(2)} {currencyName}</p>}
            </div>
          )}
        </Dialog>
      )}

      {sharedTemplates.length > 0 && (
        <section>
          <h2 className="text-sm font-semibold text-text-dim uppercase tracking-wide mb-3">Everyone</h2>
          <div className="horizon-card-grid">
            {sharedTemplates.map((tmpl) => (
              <ChoreRow
                key={tmpl.id}
                template={tmpl}
                kids={kids.filter((k) => tmpl.assignedMembers.includes(k.id))}
                currencyName={currencyName}
                isCompletedBy={isCompletedBy}
                getTaskId={getTaskId}
                onComplete={handleComplete}
                onUncomplete={handleUncomplete}
                onEdit={() => { setEditingId(tmpl.id); setShowForm(true); }}
              />
            ))}
          </div>
        </section>
      )}

      {templatesByKid.map(({ kid, templates: kidTemplates }) => kidTemplates.length > 0 && (
        <section key={kid.id}>
          <h2 className="text-sm font-semibold uppercase tracking-wide mb-3" style={{ color: kid.color }}>
            {kid.name}
          </h2>
          <div className="horizon-card-grid">
            {kidTemplates.map((tmpl) => (
              <ChoreRow
                key={tmpl.id}
                template={tmpl}
                kids={[kid]}
                currencyName={currencyName}
                isCompletedBy={isCompletedBy}
                getTaskId={getTaskId}
                onComplete={handleComplete}
                onUncomplete={handleUncomplete}
                onEdit={() => { setEditingId(tmpl.id); setShowForm(true); }}
              />
            ))}
          </div>
        </section>
      ))}

      {templates.length === 0 && !showForm && (
        <p className="text-text-dim text-center py-8">No chores yet.</p>
      )}

      {templates.length > 0 && visibleCount === 0 && !showForm && (
        <p className="text-text-dim text-center py-8">
          {onlyUnfinished ? 'No unfinished chores.' : 'Chores exist, but none are assigned to kids.'}
        </p>
      )}
    </div>
  );
}

function ChoreRow({
  template, kids, currencyName, isCompletedBy, getTaskId, onComplete, onUncomplete, onEdit,
}: {
  template: ChoreTemplate;
  kids: FamilyMember[];
  currencyName: string;
  isCompletedBy: (tmpl: ChoreTemplate, memberId: string) => boolean;
  getTaskId: (tmpl: ChoreTemplate, memberId: string) => number | undefined;
  onComplete: (vikunjaTaskId: number) => void;
  onUncomplete: (vikunjaTaskId: number) => void;
  onEdit: () => void;
}) {
  const hold = usePressHold(onEdit);
  const allDone = kids.length > 0 && kids.every((k) => isCompletedBy(template, k.id));

  return (
    <div {...hold} onContextMenu={event => { event.preventDefault(); onEdit(); }} className={`min-w-0 touch-pan-y select-none rounded-xl border border-border-subtle bg-surface p-3 transition-colors ${allDone ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-lg">{template.icon || '📋'}</span>
        <div className="flex-1 min-w-0">
          <button type="button" onClick={onEdit} className={`break-words text-left text-sm font-medium ${allDone ? 'line-through text-text-dim' : 'text-text-bright'}`}>{template.title}</button>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2">
            {template.recurrence && (
              <span className="text-text-dim text-[11px] capitalize">{template.recurrence}</span>
            )}
            {template.rewardAmount > 0 && (
              <span className="text-accent-green text-[11px]">+{(template.rewardAmount / 100).toFixed(2)} {currencyName}</span>
            )}
            {template.isShared && (
              <span className="text-primary-light text-[11px]">Shared</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {kids.map((kid) => {
            const done = isCompletedBy(template, kid.id);
            const taskId = getTaskId(template, kid.id);
            return (
              <button
                key={kid.id}
                data-skip-hold
                aria-label={`${kid.name}: ${done ? 'Mark incomplete' : 'Mark complete'}`}
                onClick={() => {
                  if (!taskId) return;
                  if (done) onUncomplete(taskId);
                  else onComplete(taskId);
                }}
                disabled={!taskId}
                className="flex items-center justify-center w-8 h-8 rounded-full transition-all active:scale-90"
                style={{
                  backgroundColor: done ? kid.color : 'transparent',
                  border: `2px solid ${kid.color}`,
                  opacity: done ? 1 : taskId ? 0.4 : 0.2,
                }}
                title={`${kid.name}: ${done ? 'Done' : 'Not done'}`}
              >
                {done && <span className="text-white text-xs font-bold">✓</span>}
              </button>
            );
          })}
        </div>

      </div>
    </div>
  );
}

const CHORE_ICONS = ['📋', '🧹', '🛏️', '🧽', '🗑️', '🐕', '🍽️', '📚', '🧺', '🪴', '🚿', '🪥'];

function ChoreForm({
  kids, editingTemplate, currencyName, onSave, onCancel, onDelete,
}: {
  kids: FamilyMember[];
  editingTemplate?: ChoreTemplate;
  currencyName: string;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [title, setTitle] = useState(editingTemplate?.title || '');
  const [icon, setIcon] = useState(editingTemplate?.icon || '📋');
  const [assignedMembers, setAssignedMembers] = useState<string[]>(
    editingTemplate?.configuredMembers ?? editingTemplate?.assignedMembers ?? kids.map((k) => k.id)
  );
  const [recurrence, setRecurrence] = useState(editingTemplate?.recurrence || 'daily');
  const [rewardAmount, setRewardAmount] = useState(editingTemplate?.rewardAmount || 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const toggleMember = (id: string) => {
    setAssignedMembers((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]
    );
  };

  const allSelected = kids.length > 0 && kids.every((k) => assignedMembers.includes(k.id));

  const handleSubmit = async () => {
    if (!title.trim() || assignedMembers.length === 0) return;
    setSaving(true);
    const body = {
      title: title.trim(),
      icon,
      assignedMembers,
      recurrence,
      rewardAmount,
    };
    try {
      if (editingTemplate) {
        await api.put(`/api/chore-templates/${editingTemplate.id}`, body);
      } else {
        await api.post('/api/chore-templates', body);
      }
      onSave();
    } catch (err) {
      setSaving(false);
      setError(err instanceof Error ? err.message : 'Could not save chore');
    }
  };

  return (
    <div className="space-y-4">

      <div>
        <label className="text-text-dim text-xs uppercase tracking-wide block mb-1">Title</label>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Make your bed"
          className="w-full bg-surface-light text-text-bright rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary-light"
        />
      </div>

      <div>
        <label className="text-text-dim text-xs uppercase tracking-wide block mb-1">Icon</label>
        <div className="flex flex-wrap gap-2">
          {CHORE_ICONS.map((i) => (
            <button
              key={i}
              onClick={() => setIcon(i)}
              className={`w-9 h-9 rounded-lg text-lg flex items-center justify-center transition-colors ${
                icon === i ? 'bg-primary-light/20 ring-1 ring-primary-light' : 'bg-surface-light'
              }`}
            >
              {i}
            </button>
          ))}
        </div>
      </div>

      <label className="block text-sm text-ink-muted">
        Custom emoji
        <input value={icon} onChange={event => setIcon(event.target.value)} className="ml-2 w-20 rounded-control bg-panel-raised px-2 py-1" />
      </label>

      <div>
        <label className="text-text-dim text-xs uppercase tracking-wide block mb-1">Assign To</label>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setAssignedMembers(allSelected ? [] : kids.map((k) => k.id))}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors min-h-[44px] ${
              allSelected ? 'bg-primary-light/20 text-primary-light ring-1 ring-primary-light' : 'bg-surface-light text-text-dim'
            }`}
          >
            Everyone
          </button>
          {kids.map((kid) => (
            <button
              key={kid.id}
              onClick={() => toggleMember(kid.id)}
              className="px-3 py-1.5 rounded-lg text-sm font-medium transition-colors min-h-[44px]"
              style={{
                backgroundColor: assignedMembers.includes(kid.id) ? kid.color + '33' : undefined,
                color: assignedMembers.includes(kid.id) ? kid.color : undefined,
                border: assignedMembers.includes(kid.id) ? `1px solid ${kid.color}` : undefined,
              }}
            >
              {kid.name}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="text-text-dim text-xs uppercase tracking-wide block mb-1">Frequency</label>
          <Select
            value={recurrence}
            onValueChange={(value) => setRecurrence(value)}
            className="w-full bg-surface-light text-text-bright rounded-lg px-3 py-2 text-sm outline-none min-h-[44px]"
          >
            {editingTemplate?.recurrence === 'custom' && <option value="custom">Keep existing schedule</option>}
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="once">One-time</option>
          </Select>
        </div>
        <div>
          <label className="text-text-dim text-xs uppercase tracking-wide block mb-1">Reward ({currencyName})</label>
          <div>
            <input
              type="number"
              step="0.01"
              min={0}
              value={(rewardAmount / 100).toFixed(2)}
              onChange={(e) => setRewardAmount(Math.max(0, Math.round((parseFloat(e.target.value) || 0) * 100)))}
              className="w-full bg-surface-light text-text-bright rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary-light min-h-[44px]"
            />
          </div>
        </div>
      </div>

      {error && <p className="text-accent-red text-sm">{error}</p>}

      <div className="flex items-center gap-3 pt-2">
        <button
          onClick={handleSubmit}
          disabled={!title.trim() || assignedMembers.length === 0 || saving}
          className="bg-primary-light text-surface px-5 py-2 rounded-xl text-sm font-medium disabled:opacity-50 active:scale-95 transition-transform min-h-[44px]"
        >
          {saving ? 'Saving...' : editingTemplate ? 'Update' : 'Create'}
        </button>
        <button onClick={onCancel} className="text-text-dim text-sm font-medium min-h-[44px]">Cancel</button>
        {onDelete && <button onClick={onDelete} disabled={saving} className="ms-auto min-h-11 text-sm text-negative">Remove chore</button>}
      </div>
    </div>
  );
}
