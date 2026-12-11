import React from 'react';
import { Link } from 'react-router-dom';
import { useProjects } from '../../context/AppContext';
import { Empty, ErrorState, Loading } from './States';

/** Renders `children(project, environment)` once there is a project; otherwise says why not. */
export default function ProjectGate({ children }) {
  const { activeProject, environment, loading, error, reload } = useProjects();
  if (loading) return <Loading what="your project"/>;
  if (error) return <ErrorState error={error} onRetry={reload}/>;
  if (!activeProject) return <Empty title="No project yet"><Link to="/app/projects/new">Create your first project</Link> to start monitoring.</Empty>;
  return children(activeProject, environment);
}
