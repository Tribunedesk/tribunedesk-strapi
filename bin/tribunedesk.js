#!/usr/bin/env node
'use strict';

// Developer commands for `tdkit check` (kit README, "The commands your integration
// provides"). Run from the root of the Strapi project:
//   npx tribunedesk inspect <article_id>
// It boots Strapi without its HTTP server and without the plugin's background jobs, runs
// one command, prints its result as JSON on stdout and exits. Strapi's own log goes to
// stderr, so stdout stays JSON.

const { spawnSync } = require('node:child_process');

// tdkit gives its commands the mock's test CA as TD_CA_BUNDLE. Node reads extra CAs only
// when a process starts, so the command runs itself again with NODE_EXTRA_CA_CERTS. This
// happens only when TD_CA_BUNDLE is set, which tdkit does in tests; never set it in
// production.
if (process.env.TD_CA_BUNDLE && process.env.NODE_EXTRA_CA_CERTS !== process.env.TD_CA_BUNDLE) {
  const child = spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, NODE_EXTRA_CA_CERTS: process.env.TD_CA_BUNDLE },
  });
  process.exitCode = child.status === null ? 1 : child.status;
  return;
}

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
  // No process.exit(): on Windows it can abort the process while sharp (Strapi's image
  // library) still has threads, and the exit code is lost. Let the event loop end.
  process.exitCode = code;
  setTimeout(() => {
    process.stderr.write('tribunedesk: handles still open after the command; exiting.\n');
    process.kill(process.pid, 'SIGTERM');
  }, 15_000).unref();
}

main().catch((error) => {
  process.stderr.write(`tribunedesk: ${error && error.stack ? error.stack : error}\n`);
  process.exitCode = 1;
});
