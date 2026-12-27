import React, { useId, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

/** Password input with a show/hide button. Starts hidden. `label` and the rest of the props go to the input. */
export default function PasswordField({ label, ...input }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  // Spell check stays off: some browsers send the text of a visible field to an online checker.
  return <div className="password-field">
    <label htmlFor={id}>{label}</label>
    <div>
      <input {...input} id={id} type={shown ? 'text' : 'password'} spellCheck={false} autoCapitalize="none"/>
      <button type="button" aria-label={shown ? 'Hide password' : 'Show password'} aria-controls={id} onClick={() => setShown(!shown)}><Icon size={16}/></button>
    </div>
  </div>;
}
