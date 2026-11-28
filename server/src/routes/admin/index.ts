const policies = [
  'admin::isAuthenticatedAdmin',
  { name: 'admin::hasPermissions', config: { actions: ['plugin::tribunedesk.settings'] } },
];

export default () => ({
  type: 'admin',
  routes: [
    { method: 'GET', path: '/settings', handler: 'admin.getSettings', config: { policies } },
    { method: 'PUT', path: '/settings', handler: 'admin.putSettings', config: { policies } },
    { method: 'GET', path: '/log', handler: 'admin.log', config: { policies } },
    { method: 'POST', path: '/actions/:name', handler: 'admin.action', config: { policies } },
  ],
});
