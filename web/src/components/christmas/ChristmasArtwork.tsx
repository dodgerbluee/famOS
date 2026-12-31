import { askConfirm } from '../../lib/confirm';
import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { discardQueries, useQuery } from '../../lib/query';
import { artURL, type ChristmasArt } from './season';

export function ChristmasArtwork({ disabled }: { disabled: boolean }) {
  const { hasPermission } = useAuth();
  const allowed = hasPermission('dashboard.view');
  const { data, loading, error } = useQuery<ChristmasArt | null>(
    allowed ? artURL : null,
    () => api.get(artURL),
    { staleTime: 300000 },
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  if (!allowed) return null;
  async function change(file?: File) {
    if (!file && !(await askConfirm('Remove the Christmas paintings?', 'Remove', { message: 'Every screen in your family stops showing them.' }))) return;
    setSaving(true);
    try {
      if (file) {
        if (file.size > 6 * 1024 * 1024) throw new Error('Choose an artwork file under 6 MB.');
        const json = JSON.parse(await file.text());
        if (!json?.roomEve || !json?.eve) throw new Error('Choose a Christmas artwork file.');
        await api.put(artURL, json);
      } else await api.delete(artURL);
      discardQueries((key) => key === artURL);
      setMessage(file ? 'Christmas artwork saved.' : 'Artwork removed.');
    } catch (e) {
      setMessage(
        e instanceof SyntaxError
          ? 'Choose a valid JSON file.'
          : e instanceof Error
            ? e.message
            : 'Could not update artwork.',
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <h3>Christmas artwork</h3>
      <p>
        Show the Christmas Eve and Christmas Day paintings on all family dashboards, including kiosks. This
        leaves your floor plan and switches unchanged.
      </p>
      {data && (
        <div className="flex items-center gap-2">
          <img src={data.eve} width={80} alt="Christmas Eve" />
          <img src={data.day} width={80} alt="Christmas Day" />
          <button type="button" disabled={disabled || saving} onClick={() => void change()}>
            Remove
          </button>
        </div>
      )}
      <input
        disabled={disabled || saving || loading}
        type="file"
        aria-label="Import Christmas artwork"
        accept=".json"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file && (!data || (await askConfirm('Replace the Christmas paintings?', 'Replace', { message: 'The ones you have now are deleted.' }))))
            void change(file);
        }}
      />
      <p role="status">{saving ? 'Saving artwork…' : message || (error ? 'Could not load artwork.' : '')}</p>
    </>
  );
}
