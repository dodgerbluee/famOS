import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { useQuery } from '../lib/query';

export const CAMERA_CODES = '/api/cameras/codes';

/** The cameras that ask for a code. Undefined until that is known. The server keeps them closed either way. */
export function useCameraCodes() {
  const { data, error } = useQuery<string[]>(CAMERA_CODES, () => api.get(CAMERA_CODES), { staleTime: 30_000 });
  return data ?? (error ? [] : undefined);
}

/** Home Assistant has the cameras of Frigate under the same names. */
export const isEntityOf = (camera: string, entity: string) => entity === `camera.${camera.toLowerCase().replaceAll('-', '_')}`;

/**
 * Whether the camera on screen may be shown yet. It closes again when the viewer
 * leaves it, or looks away from the page.
 */
export function useOpenedCamera(camera: string | undefined, onClose: () => void) {
  const codes = useCameraCodes();
  const [opened, setOpened] = useState<string>();
  const coded = Boolean(camera && codes?.includes(camera));
  const isOpen = coded && opened === camera;
  const open = useCallback(() => setOpened(camera), [camera]);

  if (opened && opened !== camera) setOpened(undefined);

  useEffect(() => {
    if (!isOpen) return;
    const leave = () => { if (document.hidden) onClose(); };
    document.addEventListener('visibilitychange', leave);
    return () => document.removeEventListener('visibilitychange', leave);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !camera) return;
    return () => { api.post(`/api/cameras/${encodeURIComponent(camera)}/close`, {}).catch(() => {}); };
  }, [isOpen, camera]);

  return { codes, asks: coded && !isOpen, ready: Boolean(camera && codes) && (!coded || isOpen), open };
}
