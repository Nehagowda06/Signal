import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AppContext';

// UI routing only. Every protected API endpoint must independently verify session + project authorization.
export default function ProtectedRoute({ children }) {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/auth/sign-in" replace state={{ from: location }} />;
  return children;
}
