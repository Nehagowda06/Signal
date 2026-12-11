import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import * as authAdapter from '../lib/authAdapter';
import * as projectRepository from '../lib/projectRepository';

const AuthContext = createContext(null);
const ProjectContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [busy, setBusy] = useState(false);

  const runAuth = async action => {
    setBusy(true);
    try {
      const result = await action();
      setUser(result.user);
      return result;
    } finally {
      setBusy(false);
    }
  };

  const value = useMemo(() => ({
    user,
    busy,
    signIn: credentials => runAuth(() => authAdapter.signInWithCredentials(credentials)),
    signUp: credentials => runAuth(() => authAdapter.signUpWithCredentials(credentials)),
    devBypass: () => runAuth(() => authAdapter.createDevelopmentSession()),
    signOut: async () => {
      await authAdapter.signOutSession();
      setUser(null);
    }
  }), [user, busy]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function ProjectProvider({ children }) {
  const [projects, setProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState(null);

  useEffect(() => {
    let mounted = true;
    projectRepository.listProjects().then(items => {
      if (mounted) {
        setProjects(items);
        const storedId = projectRepository.getStoredActiveProjectId();
        const preferred = items.some(item => item.id === storedId) ? storedId : items[0]?.id || null;
        setActiveProjectId(current => current || preferred);
      }
    }).catch(error => { if (mounted) console.error('Could not load projects:', error); });
    return () => { mounted = false; };
  }, []);

  const activeProject = projects.find(project => project.id === activeProjectId) || null;
  const value = useMemo(() => ({
    projects,
    activeProject,
    selectProject: projectId => { setActiveProjectId(projectId); projectRepository.storeActiveProjectId(projectId); },
    createProject: async input => {
      const project = await projectRepository.createProject(input);
      setProjects(current => [project, ...current]);
      setActiveProjectId(project.id);
      projectRepository.storeActiveProjectId(project.id);
      return project;
    }
  }), [projects, activeProject]);

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}

export function useProjects() {
  const context = useContext(ProjectContext);
  if (!context) throw new Error('useProjects must be used within ProjectProvider');
  return context;
}
