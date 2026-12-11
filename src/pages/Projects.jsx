import React from 'react';
import { useLocation } from 'react-router-dom';
import { Activity, ArrowUpRight, Plus, RadioTower } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { ErrorState, Loading } from '../components/console/States';
import { PageHeading } from '../components/UI';
import { supportedWorkflows } from '../config/marketingIntegrations';
import { formatTime } from '../lib/format';
import { useProjects } from '../context/AppContext';

export default function Projects() {
  const { projects, selectProject, loading, error, reload } = useProjects();
  const location = useLocation();
  const navigate = useNavigate();
  const openProject = (project, view) => {
    selectProject(project.id);
    navigate(view === 'setup' ? `/app/projects/${project.id}/setup` : '/app/overview');
  };
  const workflowTitle = project => supportedWorkflows.find(item => item.id === project.workflow)?.title ?? project.workflow;

  if (loading) return <Loading what="your projects"/>;
  if (error) return <ErrorState error={error} onRetry={reload}/>;

  return <div className="projects-page">
    {location.state?.created && <div className="project-created-notice" role="status"><span><i/> Project created</span><small>Test and Live environments are ready. Connect your app to start monitoring.</small></div>}
    <PageHeading eyebrow="WORKSPACE / PROJECTS" title="Your projects" subtitle="Choose an application to inspect, or create a new project." actions={<Link className="button button-blue" to="/app/projects/new"><Plus size={15}/> New project</Link>}/>
    <div className="projects-intro-row"><div><span className="eyebrow">PROJECT DIRECTORY</span><p>Each project keeps its own environments, monitoring configuration and incident history.</p></div><span className="projects-count">{String(projects.length).padStart(2, '0')} PROJECTS</span></div>
    {projects.length ? <div className="project-card-grid">{projects.map((project, index) => <article className="project-card" key={project.id}>
      <div className="project-card-top"><span className="project-index">PROJECT / {String(index + 1).padStart(2, '0')}</span></div>
      <div className="project-card-title-row"><div className="project-symbol">{project.name.slice(0, 1).toUpperCase()}</div><div><h2>{project.name}</h2><p>{workflowTitle(project)}</p></div></div>
      <div className="project-card-stats"><div><span>ENVIRONMENTS</span><b className="project-env-pair"><i className="test-dot"/>TEST <i className="live-dot"/>LIVE</b></div><div><span>CREATED</span><b>{formatTime(project.createdAt)}</b></div></div>
      <div className="project-card-bottom"><button type="button" onClick={() => openProject(project, 'overview')}>Open overview <ArrowUpRight size={14}/></button><button type="button" onClick={() => openProject(project, 'setup')}>Setup <ArrowUpRight size={14}/></button></div>
    </article>)}</div> : <div className="projects-empty"><RadioTower size={24}/><h2>No projects yet</h2><p>Create your first project to start monitoring webhook outcomes and API reliability.</p><Link to="/app/projects/new" className="button button-blue"><Plus size={15}/> Create project</Link></div>}
    <div className="projects-create-band"><div><Activity size={17}/><span><b>New application?</b><small>Set up a project and choose the workflow that matches your stack.</small></span></div><Link to="/app/projects/new">Create a project <ArrowUpRight size={14}/></Link></div>
  </div>;
}
