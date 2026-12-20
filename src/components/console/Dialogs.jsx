import React from 'react';
import { Button, Modal } from '../UI';
import { useAction } from '../../lib/useAction';

export const Spinner = () => <i className="spinner" aria-hidden="true"/>;

export const Failure = ({ failure }) => (failure ? <p className="dialog-error" role="alert">{failure.text}</p> : null);

/** Submit button that says what is being waited for, and offers "Try again" after a failure. */
export function ActionButton({ busy, failure, busyLabel, children, ...props }) {
  return <Button variant="blue" disabled={busy} {...props}>{busy ? <><Spinner/> {busyLabel}</> : failure ? 'Try again' : children}</Button>;
}

/** Are-you-sure dialog that stays open until the change is confirmed by the server. */
export function ConfirmDialog({ title, body, confirmLabel, busyLabel, onConfirm, onClose }) {
  const action = useAction();
  const confirm = async () => { if (await action.run(onConfirm)) onClose(); };
  return <Modal title={title} onClose={action.busy ? undefined : onClose}>
    <div className="modal-form">
      <p className="dialog-text">{body}</p>
      <Failure failure={action.failure}/>
      <div className="modal-actions"><Button disabled={action.busy} onClick={onClose}>Cancel</Button><ActionButton busy={action.busy} failure={action.failure} busyLabel={busyLabel} onClick={confirm}>{confirmLabel}</ActionButton></div>
    </div>
  </Modal>;
}

/** A second try after a lost answer finds the thing already gone: that is success, not an error. */
export const goneIsDone = change => async () => {
  try { await change(); } catch (error) { if (error?.code !== 'not_found') throw error; }
};
