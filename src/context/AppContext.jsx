import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import * as auth from '../lib/auth';
import { useLoad } from '../lib/useLoad';

const AuthContext = createContext(null);
const ProjectContext = createContext(null);
const ACTIVE_KEY = 'signal.activeProject';
const ENV_KEY = 'signal.environment';
const MAX_PAGES = 10;

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => auth.watchUser(next => {
    // Same person after a token refresh keeps the same object, so views do not reload.
    setUser(current => (current && next && current.id === next.id ? current : next));
    setReady(true);
  }), []);

  const run = useCallback(async action => {
    setBusy(true);
    try {
      return await action();
    } finally {
      setBusy(false);
    }
  }, []);

  const value = useMemo(() => ({
    user,
    ready,
    busy,
    signIn: credentials => run(() => auth.signIn(credentials)),
    enabledProviders: () => auth.enabledProviders(),
    signInWithProvider: provider => run(() => auth.signInWithProvider(provider)),
    signUp: credentials => run(() => auth.signUp(credentials)),
    resendSignupCode: email => run(() => auth.resendSignupCode(email)),
    sendResetCode: email => run(() => auth.sendResetCode(email)),
    verifySignupCode: input => run(() => auth.verifySignupCode(input)),
    verifyResetCode: input => run(() => auth.verifyResetCode(input)),
    setNewPassword: password => run(() => auth.setNewPassword(password)),
    signOut: () => run(() => auth.signOut()),
  }), [user, ready, busy, run]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Every project of the signed-in user. The count is capped by the server quota; the page loop is bounded too. */
async function allProjects() {
  const items = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await api.listProjects({ query: { limit: 100, cursor } });
    items.push(...result.items);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

export function ProjectProvider({ children }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const loaded = useLoad(() => (userId ? allProjects() : Promise.resolve([])), [userId]);
  const [selectedId, setSelectedId] = useState(() => sessionStorage.getItem(ACTIVE_KEY));
  // Kept like the chosen project, so a reload does not drop someone from Live back to Test.
  const [environment, setStoredEnvironment] = useState(() => (sessionStorage.getItem(ENV_KEY) === 'live' ? 'live' : 'test'));

  const projects = loaded.data ?? [];
  const activeProject = projects.find(project => project.id === selectedId) ?? projects[0] ?? null;

  const setEnvironment = useCallback(env => {
    setStoredEnvironment(env);
    sessionStorage.setItem(ENV_KEY, env);
  }, []);

  const selectProject = useCallback(id => {
    setSelectedId(id);
    sessionStorage.setItem(ACTIVE_KEY, id);
  }, []);

  const value = {
    projects,
    activeProject,
    // True only when the person picked this project; `activeProject` alone falls back to the first one.
    selected: projects.some(project => project.id === selectedId),
    environment,
    setEnvironment,
    selectProject,
    loading: Boolean(userId) && loaded.loading && loaded.data === null,
    error: loaded.error,
    reload: loaded.reload,
    createProject: async input => {
      const project = await api.createProject({ body: input });
      selectProject(project.id);
      loaded.reload();
      return project;
    },
    renameProject: async (projectId, name) => {
      await api.updateProject({ projectId, body: { name } });
      loaded.reload();
    },
    deleteProject: async projectId => {
      await api.deleteProject({ projectId });
      loaded.reload();
    },
  };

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
