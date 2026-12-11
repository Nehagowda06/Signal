// Replace this demo source with the generated API client when the backend is connected.
export const demoUser = {
  id: 'demo-user',
  name: 'Demo Operator',
  email: 'operator@example.test',
  planLabel: 'Developer workspace'
};

export const demoProjects = [
  {
    id: 'prj_acme_commerce',
    name: 'Acme Commerce',
    description: 'Payments, subscriptions and transactional email',
    environment: 'live',
    health: 'Operational',
    openIncidents: 0,
    monitoredServices: 4,
    updatedLabel: 'Updated recently'
  },
  {
    id: 'prj_northstar_api',
    name: 'Northstar API',
    description: 'Public API and third-party service integrations',
    environment: 'test',
    health: 'Needs attention',
    openIncidents: 2,
    monitoredServices: 3,
    updatedLabel: 'Updated recently'
  }
];

export const appConfig = {
  productName: 'Signal',
  productTagline: 'Integration reliability for the software you ship.',
  marketingNavigation: [
    { label: 'Platform', to: '/platform' },
    { label: 'How it works', to: '/how-it-works' },
    { label: 'Integrations', to: '/integrations' },
    { label: 'Docs', to: '/docs' }
  ]
};
