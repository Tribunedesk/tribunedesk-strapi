#!/usr/bin/env node
'use strict';

// Developer commands for `tdkit check` (kit README, "The commands your integration
// provides"). Run from the root of the Strapi project:
//   npx tribunedesk inspect <article_id>
// It boots Strapi without its HTTP server and without the plugin's background jobs, runs
// one command, prints its result as JSON on stdout and exits. Strapi's own log goes to
// stderr, so stdout stays JSON.

process.env.TRIBUNEDESK_CLI = '1';
process.env.STRAPI_TELEMETRY_DISABLED = 'true';

const out = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, encoding, cb) => process.stderr.write(chunk, encoding, cb);

async function main() {
  const strapiPath = require.resolve('@strapi/strapi', { paths: [process.cwd()] });
  const { createStrapi, compileStrapi } = require(strapiPath);
  const appContext = await compileStrapi({ appDir: process.cwd(), ignoreDiagnostics: true });
  const app = await createStrapi(appContext).load();
  let code = 0;
  try {
    const result = await app.plugin('tribunedesk').service('cli').run(process.argv.slice(2));
    out(`${JSON.stringify(result === undefined ? null : result)}\n`);
  } catch (error) {
    process.stderr.write(`tribunedesk: ${error && error.message ? error.message : error}\n`);
    code = 1;
  }
  await app.destroy().catch(() => undefined);
  process.exit(code);
}

main().catch((error) => {
  process.stderr.write(`tribunedesk: ${error && error.stack ? error.stack : error}\n`);
  process.exit(1);
});
