import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Terminal } from 'lucide-react';
import { DOC_SECTIONS, FAQ } from '../lib/docsContent';

function Section({ section, index }) {
  const { id, title, intro, steps, points, table, code, note } = section;
  return <article className="docs-section" id={id}>
    <span className="docs-section-number">{String(index + 1).padStart(2, '0')}</span>
    <h2>{title}</h2>
    <p>{intro}</p>
    {steps && <ol className="docs-steps">{steps.map(([name, text]) => <li key={name}><b>{name}</b><span>{text}</span></li>)}</ol>}
    {code && <><div className="setup-code-head"><span><Terminal size={13}/> {code.file}</span></div><pre className="setup-code-block docs-code"><code>{code.text}</code></pre></>}
    {points && <dl className="docs-points">{points.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}</dl>}
    {table && <div className="table-wrap"><table className="data-table docs-table"><thead><tr>{table.head.map(cell => <th key={cell}>{cell}</th>)}</tr></thead><tbody>{table.rows.map(row => <tr key={row[0]}>{row.map(cell => <td key={cell}>{cell}</td>)}</tr>)}</tbody></table></div>}
    {note && <p className="docs-note">{note}</p>}
  </article>;
}

/** The user guide: contents on the side, sections in reading order, questions last. */
export default function DocsGuide() {
  const { hash } = useLocation();
  // The page is drawn after the browser looked for the anchor, so a link such as /docs#faq needs a push.
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  return <div className="docs-layout">
    <nav className="docs-contents" aria-label="On this page"><b>ON THIS PAGE</b>{DOC_SECTIONS.map(({ id, title }) => <a key={id} href={`#${id}`}>{title}</a>)}<a href="#faq">Questions and answers</a></nav>
    <div className="docs-body">
      {DOC_SECTIONS.map((section, index) => <Section key={section.id} section={section} index={index}/>)}
      <section className="docs-section" id="faq">
        <span className="docs-section-number">FAQ</span>
        <h2>Questions and answers</h2>
        <div className="docs-faq">{FAQ.map(([question, answer]) => <details key={question}><summary>{question}</summary><p>{answer}</p></details>)}</div>
      </section>
    </div>
  </div>;
}
