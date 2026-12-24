import { useState } from 'react';
import { api } from '../../api/client';
import { useQuery, setQueryData } from '../../lib/query';

type Task = { id: string; title: string; done: boolean };
export function useChecklist(date: string) {
  const url = '/api/christmas/tasks/' + date;
  const {
    data: list = [],
    error,
    loading,
    refetch,
  } = useQuery<Task[]>(url, () => api.get(url), { refetchInterval: 60000 });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function save(change: Partial<Task>) {
    if (busy) return false;
    setBusy(true);
    try {
      const saved = await api.put<Task[]>(url, change);
      setQueryData(url, saved);
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      refetch();
      return false;
    } finally {
      setBusy(false);
    }
  }
  return {
    list,
    loading,
    busy,
    failed: failed || !!error,
    save,
    refetch: () => {
      setFailed(false);
      refetch();
    },
    done: list.filter((t) => t.done).length,
  };
}
