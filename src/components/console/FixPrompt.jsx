import React, { useState } from 'react';
import { Clipboard } from 'lucide-react';
import { Button } from '../UI';

export const BUILDERS = [
  { id: 'lovable', name: 'Lovable' }, { id: 'bolt', name: 'Bolt' }, { id: 'v0', name: 'v0' },
  { id: 'cursor', name: 'Cursor' }, { id: 'claude_code', name: 'Claude Code' }, { id: 'replit', name: 'Replit' },
];

/** Builds the prompt on the server, shows it as text, then copies it. Nothing is stored. */
export function FixPrompt({ loadPrompt }) {
  const [builder, setBuilder] = useState(BUILDERS[0].id);
  const [state, setState] = useState({ busy: false, prompt: '', note: '' });

  const copy = async () => {
    setState({ busy: true, prompt: '', note: '' });
    try {
      const { prompt } = await loadPrompt(builder);
      const copied = await navigator.clipboard.writeText(prompt).then(() => true, () => false);
      setState({ busy: false, prompt, note: copied ? 'Copied.' : 'Select the text below and copy it.' });
    } catch (error) {
      setState({ busy: false, prompt: '', note: error.message });
    }
  };

  return <div className="setup-ai-prompt">
    <b>Fix it with your AI builder</b>
    <p>Pick your builder, copy the prompt and paste it into its chat.</p>
    <label className="setup-field"><span>Builder</span><select value={builder} onChange={event => setBuilder(event.target.value)}>{BUILDERS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <Button variant="blue" onClick={copy} disabled={state.busy}><Clipboard size={13}/> {state.busy ? 'Building…' : 'Copy fix prompt'}</Button>
    {state.note && <p role="status">{state.note}</p>}
    {state.prompt && <pre className="inspector-code">{state.prompt}</pre>}
  </div>;
}
