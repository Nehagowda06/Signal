import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import { AuthProvider, ProjectProvider } from './context/AppContext';
import Home from './pages/Home';
import AuthPage from './pages/AuthPage';
import { ConfirmEmail, ForgotPassword, ResetPassword } from './pages/AuthCode';
import MarketingSubpage from './pages/MarketingSubpages';
import Overview from './pages/Overview';
import Events from './pages/Events';
import Checks from './pages/Checks';
import Incidents from './pages/Incidents';
import Integrations from './pages/Integrations';
import SettingsPage from './pages/Settings';
import Projects from './pages/Projects';
import NewProject from './pages/NewProject';
import Setup from './pages/Setup';
import Troubleshooting from './pages/Troubleshooting';

export default function App() {
  return <AuthProvider><ProjectProvider><Routes>
    <Route path="/" element={<Home/>}/>
    <Route path="/platform" element={<MarketingSubpage page="platform"/>}/>
    <Route path="/how-it-works" element={<MarketingSubpage page="process"/>}/>
    <Route path="/integrations" element={<MarketingSubpage page="integrations"/>}/>
    <Route path="/docs" element={<MarketingSubpage page="docs"/>}/>
    <Route path="/auth/sign-in" element={<AuthPage mode="sign-in"/>}/>
    <Route path="/auth/sign-up" element={<AuthPage mode="sign-up"/>}/>
    <Route path="/auth/confirm" element={<ConfirmEmail/>}/>
    <Route path="/auth/forgot-password" element={<ForgotPassword/>}/>
    <Route path="/auth/reset-password" element={<ResetPassword/>}/>
    <Route path="/app" element={<ProtectedRoute><Layout/></ProtectedRoute>}>
      <Route index element={<Navigate to="projects" replace/>}/>
      <Route path="projects" element={<Projects/>}/>
      <Route path="projects/new" element={<NewProject/>}/>
      <Route path="projects/:projectId/setup" element={<Setup/>}/>
      <Route path="overview" element={<Overview/>}/>
      <Route path="events" element={<Events/>}/>
      <Route path="checks" element={<Checks/>}/>
      <Route path="incidents" element={<Incidents/>}/>
      <Route path="troubleshooting" element={<Troubleshooting/>}/>
      <Route path="integrations" element={<Integrations/>}/>
      <Route path="settings" element={<SettingsPage/>}/>
    </Route>
    <Route path="*" element={<Navigate to="/" replace/>}/>
  </Routes></ProjectProvider></AuthProvider>;
}
