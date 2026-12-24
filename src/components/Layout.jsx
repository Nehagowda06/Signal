import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, Link, useNavigate } from 'react-router-dom';
import { Activity, AlertTriangle, Blocks, ChevronDown, CircleHelp, Globe2, Menu, Webhook, X, FolderKanban, Settings, LogOut, BookOpen } from 'lucide-react';
import { BrandMark } from './UI';
import { useAuth, useProjects } from '../context/AppContext';
import ProjectBanners from './console/ProjectBanners';
import TopSearch from './TopSearch';
import ChooseProject from './console/ChooseProject';
import { linkTarget, shellState } from '../lib/navState';

const nav = [
  { label: 'Projects', to: '/app/projects', icon: FolderKanban },
  { label: 'Overview', to: '/app/overview', icon: Activity },
  { label: 'Webhook events', to: '/app/events', icon: Webhook },
  { label: 'API checks', to: '/app/checks', icon: Globe2 },
  { label: 'Incidents', to: '/app/incidents', icon: AlertTriangle },
  { label: 'Integrations', to: '/app/integrations', icon: Blocks },
  { label: 'Troubleshooting', to: '/app/troubleshooting', icon: CircleHelp }
];

export default function Layout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [envOpen, setEnvOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef(null);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, signOut } = useAuth();
  const { activeProject, environment, setEnvironment, projects, selected, selectProject, loading } = useProjects();
  const { showSidebar, needsChoice } = shellState(location.pathname, { selected, projectCount: projects.length, loading });
  const title = nav.find(n => n.to === location.pathname)?.label || (location.pathname.endsWith('/settings') ? 'Settings' : location.pathname.endsWith('/new') ? 'New project' : location.pathname.endsWith('/setup') ? 'Project setup' : 'Workspace');

  // A link from an alert mail opens on the project and environment it is about.
  useEffect(() => {
    const target = linkTarget(location.search);
    if (target.projectId) selectProject(target.projectId);
    if (target.env) setEnvironment(target.env);
  }, [location.search]);

  useEffect(() => {
    const closeOnOutside = event => {
      if (profileRef.current && !profileRef.current.contains(event.target)) setProfileOpen(false);
    };
    const closeOnEscape = event => { if (event.key === 'Escape') setProfileOpen(false); };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  const handleSignOut = async () => {
    await signOut();
    navigate('/', { replace: true });
  };

  return <div className={`console-shell ${showSidebar ? '' : 'no-sidebar'}`}>
    {showSidebar && <aside className={`console-sidebar ${mobileOpen ? 'mobile-open' : ''}`}>
      <div className="sidebar-brand-row"><Link to="/app/projects" aria-label="Signal projects"><BrandMark/></Link><button className="mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close navigation"><X size={18}/></button></div>
      <Link className="workspace-select" to="/app/projects"><span className="workspace-cube">{activeProject?.name?.slice(0, 1).toUpperCase() || 'S'}</span><span><b>{activeProject?.name || 'Your projects'}</b><small>Project workspace</small></span><ChevronDown size={14}/></Link>
      <div className="nav-label">WORKSPACE</div>
      <nav className="console-nav" aria-label="Workspace navigation">{nav.map(({ label, to, icon: Icon }) => <NavLink key={to} to={to} onClick={() => setMobileOpen(false)}><Icon size={16}/><span>{label}</span></NavLink>)}</nav>
    </aside>}

    <main className="console-main">
      <header className="console-topbar">
        {showSidebar
          ? <button className="mobile-menu" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu size={18}/></button>
          : <Link className="topbar-brand" to="/app/projects" aria-label="Signal projects"><BrandMark/></Link>}
        <div className="crumbs"><Link to="/app/projects">Projects</Link>{showSidebar && <><b>/</b><span>{activeProject?.name}</span><b>/</b><strong>{title}</strong></>}</div>
        <div className="topbar-actions">
          <TopSearch pages={showSidebar ? nav : nav.slice(0, 1)}/>
          {showSidebar && <div className="env-select-wrap"><button className="env-select" onClick={() => setEnvOpen(v => !v)}><i/>{environment === 'live' ? 'Live' : 'Test'} environment<ChevronDown size={12}/></button>{envOpen && <div className="env-menu"><button onClick={() => { setEnvironment('test'); setEnvOpen(false); }}><i/>Test <small>isolated</small></button><button onClick={() => { setEnvironment('live'); setEnvOpen(false); }}><span className="env-dot-preview"/>Live <small>production</small></button></div>}</div>}
          <button className="top-help" onClick={() => navigate('/docs')}><CircleHelp size={15}/> Help</button>
          <div className="profile-menu-wrap" ref={profileRef}>
            <button className={`profile-trigger ${profileOpen ? 'is-open' : ''}`} aria-label="Open profile menu" aria-haspopup="menu" aria-expanded={profileOpen} onClick={() => setProfileOpen(value => !value)}><span className="profile-avatar">{(user?.name || 'U').split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase()}</span><ChevronDown size={13}/></button>
            {profileOpen && <div className="profile-dropdown" role="menu">
              <div className="profile-dropdown-heading"><b>{user?.name || 'Your account'}</b><small>{user?.email || ''}</small></div>
              <div className="profile-dropdown-divider"/>
              <Link role="menuitem" to="/docs" onClick={() => setProfileOpen(false)}><BookOpen size={14}/> Documentation <small>↗</small></Link>
              <button role="menuitem" className="profile-signout" onClick={handleSignOut}><LogOut size={14}/> Sign out</button>
              <div className="profile-dropdown-divider"/>
              <Link role="menuitem" className="profile-settings-link" to="/app/settings" onClick={() => setProfileOpen(false)}><Settings size={14}/> Settings</Link>
            </div>}
          </div>
        </div>
      </header>
      <div className="console-content">{showSidebar && <ProjectBanners/>}{needsChoice ? <ChooseProject projects={projects} onChoose={selectProject}/> : <Outlet/>}</div>
    </main>
    {mobileOpen && <button className="mobile-scrim" onClick={() => setMobileOpen(false)} aria-label="Close menu"/>}
  </div>;
}
