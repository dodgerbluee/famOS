import { useContext } from 'react';
import { LeaveDialog } from '../../lib/leaveDialog';

/** Closes the dialog around it the same way as Escape does, so typed work is asked about. */
export function CancelButton({ disabled = false }: { disabled?: boolean }) {
  const leave = useContext(LeaveDialog);
  return <button type="button" className="hz-button" disabled={disabled} onClick={leave}>Cancel</button>;
}
