import type { Connection } from '../../api/client';
import { formatDate, useTimezone } from '../../lib/timezone';
import { Badge } from '../ui/SettingRow';

/** The providers that someone can sign in with. On a phone each row stacks, which is why the roles are written out. */
export function ConnectionsTable({ connections, disabled = false, onDisconnect }: {
  connections: Connection[]; disabled?: boolean; /** Left out when nobody can disconnect here. */ onDisconnect?: (connection: Connection) => void;
}) {
  const timezone = useTimezone();
  const day = (at: string) => formatDate(new Date(at), timezone, { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <table role="table" aria-label="Single sign-on" className="hz-connections">
      <thead role="rowgroup">
        <tr role="row">
          {['Provider', 'Connected', 'Last used'].map((name) => <th key={name} role="columnheader" scope="col">{name}</th>)}
          {onDisconnect && <th role="columnheader" scope="col"><span className="sr-only">Disconnect</span></th>}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {connections.map((connection) => (
          <tr key={connection.provider} role="row">
            <td role="cell" data-label="Provider"><span className="flex flex-wrap items-center gap-2"><b className="min-w-0 font-semibold">{connection.providerName}</b>{!connection.enabled && <Badge status="off" />}</span></td>
            <td role="cell" data-label="Connected">{connection.connectedAt ? day(connection.connectedAt) : 'Before this was recorded'}</td>
            <td role="cell" data-label="Last used">{connection.lastUsedAt ? day(connection.lastUsedAt) : 'Not yet'}</td>
            {onDisconnect && <td role="cell"><button type="button" className="hz-button" aria-label={`Disconnect ${connection.providerName}`} disabled={disabled} onClick={() => onDisconnect(connection)}>Disconnect</button></td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
