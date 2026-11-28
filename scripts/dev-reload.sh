#!/usr/bin/env bash
# Development loop: build the plugin and copy it into demo/node_modules (no reinstall).
set -euo pipefail
cd "$(dirname "$0")/.."
npx strapi-plugin build >/dev/null
rm -rf demo/node_modules/strapi-plugin-tribunedesk/dist demo/node_modules/strapi-plugin-tribunedesk/bin
cp -r dist bin demo/node_modules/strapi-plugin-tribunedesk/
echo "plugin copied into demo"
