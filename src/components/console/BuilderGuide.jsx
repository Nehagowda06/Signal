import React from 'react';
import { GUIDE_CHECKED, guideFor } from '../../lib/guides';

export default function BuilderGuide({ workflow, builder, name }) {
  const guide = guideFor(workflow, builder);
  if (!guide) return null;
  return <div className="setup-guidance">
    <b>Step by step in {name}</b>
    <ul>{guide.steps.map(([title, text]) => <li key={title}><b>{title}.</b> {text}</li>)}</ul>
    {guide.sources.length > 0 && <div className="setup-troubleshoot"><p>From the builder’s own docs, read {guide.checked ?? GUIDE_CHECKED}:</p>{guide.sources.map(([label, url]) => <p key={url}><a href={url} target="_blank" rel="noreferrer">{label}</a></p>)}</div>}
  </div>;
}
