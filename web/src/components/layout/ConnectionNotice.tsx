import { useConnected } from '../../contexts/WebSocketContext';
import { useDelayed } from '../../hooks/useDelayed';

/** Says when what is on screen may be out of date. Short drops are not worth a mention. */
export function ConnectionNotice() {
  const lost = useDelayed(!useConnected(), 8_000);
  return <span role="status" className={lost ? 'hz-offline' : undefined}>{lost && 'No connection. Showing older information.'}</span>;
}
