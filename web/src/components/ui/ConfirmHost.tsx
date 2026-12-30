import { useSyncExternalStore } from 'react';
import { answerConfirm, getConfirm, subscribeConfirm } from '../../lib/confirm';
import { Dialog } from './Dialog';

export function ConfirmHost() {
  const question = useSyncExternalStore(subscribeConfirm, getConfirm);
  if (!question) return null;
  return (
    <Dialog key={question.id} title={question.text} onClose={() => answerConfirm(false)}>
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className="hz-button" onClick={() => answerConfirm(false)}>Cancel</button>
        <button type="button" className="hz-button hz-button--danger" onClick={() => answerConfirm(true)}>{question.action}</button>
      </div>
    </Dialog>
  );
}
