import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { appConfig } from '../config/demoData';
import { useAuth } from '../context/AppContext';
import { BrandMark } from './UI';

export default function MarketingHeader() {
  const { user } = useAuth();
  return <header className="marketing-nav">
    <Link to="/" className="nav-logo" aria-label={`${appConfig.productName} home`}><BrandMark/></Link>
    <nav aria-label="Main navigation">{appConfig.marketingNavigation.map(item => <NavLink key={item.to} to={item.to}>{item.label}{item.label === 'Docs' && <ArrowUpRight size={12}/>}</NavLink>)}</nav>
    <div className="marketing-nav-actions">
      <Link to={user ? '/app/projects' : '/auth/sign-up'} className="button button-blue nav-start">{user ? 'Open Workspace' : 'Get Started'} <ArrowUpRight size={14}/></Link>
    </div>
  </header>;
}
