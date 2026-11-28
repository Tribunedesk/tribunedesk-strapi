import { PLUGIN_ID } from './pluginId';
import { Initializer } from './components/Initializer';

import type { StrapiApp } from '@strapi/strapi/admin';

const plugin: StrapiApp['appPlugins'][string] = {
  register(app) {
    // Settings → Tribune Desk (guide/complete-integration.md, "Settings and operation").
    app.addSettingsLink(
      { id: PLUGIN_ID, intlLabel: { id: `${PLUGIN_ID}.section`, defaultMessage: 'Tribune Desk' } },
      {
        id: `${PLUGIN_ID}-settings`,
        to: PLUGIN_ID,
        intlLabel: { id: `${PLUGIN_ID}.settings`, defaultMessage: 'Integration' },
        Component: () => import('./pages/Settings'),
        permissions: [{ action: 'plugin::tribunedesk.settings', subject: null }],
      }
    );

    app.registerPlugin({
      id: PLUGIN_ID,
      initializer: Initializer,
      isReady: false,
      name: PLUGIN_ID,
    });
  },

  async registerTrads({ locales }) {
    return locales.map((locale) => ({ data: {}, locale }));
  },
};

export default plugin;
