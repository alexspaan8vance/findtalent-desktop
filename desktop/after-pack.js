'use strict';

/**
 * electron-builder afterPack hook.
 *
 * electron-builder manages `node_modules` itself and STRIPS nested node_modules
 * out of `extraResources` copies — which would drop the Next standalone's traced
 * runtime deps (@prisma/client + query engine) and break the app. So instead of
 * relying on extraResources for the app payload, we copy it verbatim here, after
 * packaging, straight into resources/app.
 */

const fs = require('node:fs');
const path = require('node:path');

/** Recursive copy that preserves nested node_modules (fs.cpSync, Node 16+). */
function copy(src, dest) {
  if (!fs.existsSync(src)) {
    console.warn(`[after-pack] skip missing ${src}`);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, dereference: true });
}

exports.default = async function afterPack(context) {
  const projectRoot = path.resolve(__dirname, '..');
  const appOut = context.appOutDir; // e.g. dist-desktop/win-unpacked
  // Must match process.resourcesPath at runtime (desktop/main.js APP_ROOT).
  // Windows/Linux: <appOutDir>/resources. macOS: inside the bundle,
  // <appOutDir>/<Product>.app/Contents/Resources — writing next to the .app
  // (as v0.1.5/0.1.6 did) leaves the payload OUT of the shipped app, so the
  // server never starts on a Mac.
  const resourcesDir = context.electronPlatformName === 'darwin'
    ? path.join(appOut, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(appOut, 'resources');
  if (!fs.existsSync(resourcesDir)) {
    throw new Error(`[after-pack] resources dir not found: ${resourcesDir}`);
  }
  const appRoot = path.join(resourcesDir, 'app');

  const items = [
    ['.next/standalone', '.next/standalone'], // includes its node_modules (prisma runtime)
    ['.next/static', '.next/standalone/.next/static'],
    ['public', '.next/standalone/public'],
    ['prisma', 'prisma'],
    ['scripts/desktop-bootstrap.js', 'scripts/desktop-bootstrap.js'],
    ['desktop/template.db', 'desktop/template.db'],
    ['desktop/main.js', 'desktop/main.js'],
    ['desktop/preload.js', 'desktop/preload.js'],
    ['node_modules/prisma', 'node_modules/prisma'],
    ['node_modules/@prisma/engines', 'node_modules/@prisma/engines'],
    // scripts/desktop-bootstrap.js hashes the first-run password with bcryptjs
    // (pure JS, no deps); Next bundles it into server chunks, so it is not in
    // the standalone node_modules.
    ['node_modules/bcryptjs', 'node_modules/bcryptjs'],
  ];
  for (const [from, to] of items) {
    copy(path.join(projectRoot, from), path.join(appRoot, to));
  }

  // Sanity: the things that MUST be present for the app to run.
  const mustExist = [
    path.join(appRoot, '.next/standalone/server.js'),
    path.join(appRoot, '.next/standalone/node_modules/@prisma/client'),
    path.join(appRoot, 'desktop/template.db'),
    path.join(appRoot, 'scripts/desktop-bootstrap.js'),
    path.join(appRoot, 'node_modules/bcryptjs'),
  ];
  const missing = mustExist.filter((p) => !fs.existsSync(p));
  if (missing.length) {
    throw new Error(`[after-pack] payload incomplete:\n  ${missing.join('\n  ')}`);
  }
  // The prisma query engine is platform-specific (query_engine-windows.dll.node,
  // libquery_engine-darwin*.dylib.node, …) — assert one exists, any platform.
  const engineDir = path.join(appRoot, '.next/standalone/node_modules/.prisma/client');
  const hasEngine = fs.existsSync(engineDir) &&
    fs.readdirSync(engineDir).some((f) => /query_engine/i.test(f));
  if (!hasEngine) {
    throw new Error(`[after-pack] no prisma query engine in ${engineDir}`);
  }
  console.log(`[after-pack] app payload assembled OK in ${appRoot}`);
};
