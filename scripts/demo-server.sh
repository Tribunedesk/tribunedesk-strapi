#!/usr/bin/env bash
# Starts the demo Strapi in the foreground for tdkit check (run it in the background).
# TD_CA_BUNDLE: the tdkit mock's test CA, so image downloads from the mock verify.
cd "$(dirname "$0")/../demo"
export STRAPI_TELEMETRY_DISABLED=true
[ -n "${TD_CA_BUNDLE:-}" ] && export NODE_EXTRA_CA_CERTS="$TD_CA_BUNDLE"
exec node node_modules/@strapi/strapi/bin/strapi.js start
