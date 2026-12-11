import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AppContext';
import { Loading } from './console/States';

// UI routing only. Every protected API endpoint independently verifies the session and project ownership.
export default function ProtectedRoute({ children }) {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <Loading what="your session"/>;
  if (!user) return <Navigate to="/auth/sign-in" replace state={{ from: location }} />;
  return children;
}
