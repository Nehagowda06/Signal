import { useCallback, useEffect, useRef, useState } from 'react';

/** One short status message with the existing toast style. */
export function useToast(ms = 4000) {
  const [message, setMessage] = useState('');
  const timer = useRef(null);
  const notify = useCallback(text => {
    clearTimeout(timer.current);
    setMessage(text);
    timer.current = setTimeout(() => setMessage(''), ms);
  }, [ms]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [message, notify];
}
