import { useCallback, useRef, useState } from 'react';
import { describeFailure } from './action';

/** One change at a time: `run` ignores a second call while the first is waiting for its answer. */
export function useAction() {
  const [state, setState] = useState({ busy: false, failure: null });
  const running = useRef(false);
  const run = useCallback(async change => {
    if (running.current) return false;
    running.current = true;
    setState({ busy: true, failure: null });
    try {
      await change();
      setState({ busy: false, failure: null });
      return true;
    } catch (error) {
      setState({ busy: false, failure: describeFailure(error) });
      return false;
    } finally { running.current = false; }
  }, []);
  return { ...state, run };
}
