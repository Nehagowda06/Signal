import React, { useEffect, useState } from 'react';
import { Check, Clipboard } from 'lucide-react';

/** A copy button that says so on itself. `onCopy` resolves to false when the clipboard refused. */
export default function CopyButton({ onCopy, label = 'Copy code', trailing = false, plain = false }) {
  const [copied, setCopied] = useState(0); // counts, so a second click restarts the timer
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(0), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const click = async () => { if (await onCopy()) setCopied(count => count + 1); };
  const icon = plain ? null : copied ? <Check size={13}/> : <Clipboard size={13}/>;
  const text = copied ? 'Copied' : label;
  return <button type="button" onClick={click}>{trailing ? <>{text} {icon}</> : <>{icon}{text}</>}</button>;
}
