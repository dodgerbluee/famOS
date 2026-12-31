import { useSyncExternalStore } from 'react';
import { answerConfirm, getConfirm, subscribeConfirm } from '../../lib/confirm';
import { Dialog } from './Dialog';

export function ConfirmHost() {
  const question = useSyncExternalStore(subscribeConfirm, getConfirm);
  if (!question) return null;
  return (
    <Dialog key={question.id} size="small" title={question.text} description={question.message} onClose={() => answerConfirm(false)}>
      <div className="hz-dialog-actions">
        <button type="button" data-keep className="hz-button" onClick={() => answerConfirm(false)}>{question.cancel}</button>
        <button type="button" className="hz-button hz-button--danger" onClick={() => answerConfirm(true)}>{question.action}</button>
      </div>
    </Dialog>
  );
}
