import { useEffect, useState } from 'react';

/** True once something has been so for a while. Short moments are not worth showing. */
export function useDelayed(on: boolean, ms: number) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = window.setTimeout(() => setLate(true), ms);
    return () => { window.clearTimeout(timer); setLate(false); };
  }, [on, ms]);
  return on && late;
}
