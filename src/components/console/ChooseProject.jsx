import React from 'react';
import { ArrowRight } from 'lucide-react';
import { PageHeading } from '../UI';
import { label } from '../../lib/format';

/** Shown in place of a project page until a project is picked. The address stays, so a link from an email still lands. */
export default function ChooseProject({ projects, onChoose }) {
  return <>
    <PageHeading eyebrow="WORKSPACE" title="Choose a project" subtitle="Each project has its own events, checks, incidents and settings."/>
    <div className="choose-list">{projects.map(project => <button type="button" key={project.id} onClick={() => onChoose(project.id)}>
      <span className="project-symbol">{project.name.slice(0, 1).toUpperCase()}</span><span><b>{project.name}</b><small>{label(project.workflow)}</small></span><ArrowRight size={14}/>
    </button>)}</div>
  </>;
}
