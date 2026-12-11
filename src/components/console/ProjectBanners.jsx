import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useProjects } from '../../context/AppContext';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/useLoad';
import { QuotaBanner, UndeliveredBanner } from './States';

/** Warnings that belong to the selected project on every signed-in view. Refreshed on navigation. */
function Banners({ projectId, env }) {
  const { pathname } = useLocation();
  const overview = useLoad(() => api.getOverview({ projectId, env }), [projectId, env, pathname]);
  const undelivered = useLoad(() => api.listUndeliveredAlerts({ projectId, query: { limit: 25 } }), [projectId, pathname]);
  return <>
    <QuotaBanner overview={overview.data}/>
    <UndeliveredBanner items={undelivered.data?.items} action={<Link to="/app/settings#notifications">Check your recipients</Link>}/>
  </>;
}

export default function ProjectBanners() {
  const { activeProject, environment } = useProjects();
  return activeProject ? <Banners projectId={activeProject.id} env={environment}/> : null;
}
