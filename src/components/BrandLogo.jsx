import React from 'react';

const marks = {
  stripe: <><path d="M15.2 7.3c-2.2-.8-3.5-.9-4.8-.9-2.4 0-4 .9-4 2.5 0 3.9 6.8 2 6.8 5.1 0 .7-.7 1.1-1.8 1.1-1.5 0-3.4-.5-5.1-1.4v4.1c1.5.7 3.2 1 5.2 1 3.7 0 5.7-1.6 5.7-4.1 0-4-6.8-2.2-6.8-5.1 0-.6.6-.9 1.6-.9 1.4 0 3.1.4 4.7 1.1V7.3Z"/></>,
  supabase: <><path d="M13.5 2.8 5.2 13.5h6.1l-.7 7.7 8.2-10.8h-6.1l.8-7.6Z"/><path d="M5.2 13.5h6.1l-.7 7.7" fill="none"/></>,
  resend: <><path d="M5 18V6h7.1a4.2 4.2 0 0 1 0 8.4H9.2V18H5Zm4.2-7h2.5a.9.9 0 1 0 0-1.8H9.2V11Z"/><path d="M14.5 14.4 19 18h-5.2l-2.6-2.1"/></>,
  github: <><path d="M12 2.7a9.3 9.3 0 0 0-2.9 18.1c.5.1.6-.2.6-.4v-1.6c-2.4.5-2.9-1-2.9-1-.4-1-.9-1.2-.9-1.2-.8-.5.1-.5.1-.5.9.1 1.3.9 1.3.9.8 1.3 2 1 2.5.8.1-.6.3-1 .6-1.2-1.9-.2-3.8-1-3.8-4.2 0-.9.3-1.6.9-2.2-.1-.2-.4-1.1.1-2.2 0 0 .7-.2 2.3.9a8 8 0 0 1 4.2 0c1.6-1.1 2.3-.9 2.3-.9.5 1.1.2 2 .1 2.2.6.6.9 1.3.9 2.2 0 3.2-1.9 4-3.8 4.2.3.3.6.8.6 1.6v2.3c0 .2.2.5.6.4A9.3 9.3 0 0 0 12 2.7Z"/></>,
  vercel: <><path d="M12 3.1 22 20.4H2L12 3.1Z"/></>,
  custom: <><path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5M14 4.5l-4 15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></>,
  nextjs: <><path d="M3 18.5 12 3l5.2 9h-3.1l-2.1-3.7-5.9 10.2H3Z"/><path d="M14.4 14.2 20.5 21h-3.7l-4.4-5.1 2-1.7Z"/></>,
  node: <><path d="M12 2.5 21 7.2v9.6L12 21.5 3 16.8V7.2L12 2.5Zm0 2.2L5 8.3v7.4l7 3.6 7-3.6V8.3l-7-3.6Z"/><path d="m9 9 3-1.6L15 9v6l-3 1.6L9 15V9Z"/></>,
  postgres: <><path d="M5 5.5c1.7-2.4 12.3-2.4 14 0 1.3 1.8.7 7.8-.4 10.2-.8 1.7-2.1 2.4-3.5 2.4-.7 0-1.1-.4-1.1-1.1v-2.1c0-.7-.3-1-1-1h-2c-.7 0-1 .3-1 1V17c0 .7-.4 1.1-1.1 1.1-1.4 0-2.7-.7-3.5-2.4C4.3 13.3 3.7 7.3 5 5.5Z"/><path d="M8 8.5h.1M16 8.5h.1M12 9.5v2.2" fill="none" stroke="white" strokeWidth="1.3" strokeLinecap="round"/></>,
  firebase: <><path d="m7 3 3.1 5.2-4.8 9.2L7 3Zm4.2 7.2L14 5l5 12.4-7 4.1-7-4.1 6.2-7.2Z"/></>,
};

export default function BrandLogo({ kind, name, className = '' }) {
  return <span className={`brand-logo brand-logo-${kind} ${className}`} role="img" aria-label={`${name || kind} logo`}>
    <svg viewBox="0 0 24 24" aria-hidden="true">{marks[kind] || marks.custom}</svg>
    {name && <span>{name}</span>}
  </span>;
}
