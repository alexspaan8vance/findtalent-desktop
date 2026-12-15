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
  // Keep relative symlinks as-is (the Next standalone has a few, e.g.
  // .next/node_modules/@prisma/client-<hash> -> ../../../node_modules/...).
  // Without verbatimSymlinks Node rewrites them to ABSOLUTE build-machine paths,
  // which break on the user's machine and make macOS codesign reject the bundle.
  fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true });
}

/**
 * Runtime dependency closure of top-level packages (hoisted npm layout):
 * dependencies + optionalDependencies that are installed. A nested
 * node_modules inside a package is copied along with that package.
 */
function depClosure(projectRoot, roots) {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    const pj = path.join(projectRoot, 'node_modules', name, 'package.json');
    if (!fs.existsSync(pj)) continue; // optional dep not installed on this OS
    seen.add(name);
    const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      const nested = path.join(projectRoot, 'node_modules', name, 'node_modules', dep);
      if (!fs.existsSync(nested)) queue.push(dep); // nested copies travel with the parent
    }
  }
  return [...seen].sort();
}

/** Every symlink in the payload must be relative and stay inside it. */
// On Windows, Next's standalone output links hashed externals
// (.next/standalone/.next/node_modules/<pkg>-<hash>) with ABSOLUTE junctions to
// the build machine's project (D:\a\...\node_modules\<pkg>). On a user's PC
// those point nowhere, so the server can't load e.g. @prisma/client. On
// macOS/Linux Next writes relative links into standalone/node_modules, which we
// keep. Replace every link that escapes the payload but points into the project
// with a real copy, preferring the standalone's own copy of the same path.
function materializeEscapingLinks(root, projectRoot, standaloneInPayload) {
  const fixed = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) {
        const target = fs.readlinkSync(p).replace(/^\\\\\?\\/, '');
        const resolved = path.resolve(path.dirname(p), target);
        if (resolved.startsWith(root + path.sep)) continue;
        if (!resolved.startsWith(projectRoot + path.sep)) continue;
        const rel = path.relative(projectRoot, resolved);
        const inPayload = path.join(standaloneInPayload, rel);
        const src = fs.existsSync(inPayload) ? inPayload : resolved;
        if (!fs.existsSync(src)) continue; // left for assertSymlinksInside to report
        fs.unlinkSync(p); // a symlink/junction itself, never its target
        fs.cpSync(src, p, { recursive: true, dereference: true });
        fixed.push(`${path.relative(root, p)} <- ${path.relative(src === inPayload ? root : projectRoot, src)}`);
      } else if (ent.isDirectory()) {
        walk(p);
      }
    }
  };
  walk(root);
  if (fixed.length) console.log(`[after-pack] materialized ${fixed.length} escaping link(s):\n  ${fixed.join('\n  ')}`);
}

function assertSymlinksInside(root) {
  const bad = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) {
        const target = fs.readlinkSync(p);
        const resolved = path.resolve(path.dirname(p), target);
        if (path.isAbsolute(target) || !resolved.startsWith(root + path.sep) || !fs.existsSync(resolved)) {
          bad.push(`${path.relative(root, p)} -> ${target}`);
        }
      } else if (ent.isDirectory()) {
        walk(p);
      }
    }
  };
  walk(root);
  if (bad.length) throw new Error(`[after-pack] symlinks escaping the payload:\n  ${bad.join('\n  ')}`);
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
  ];
  // The prisma CLI (+ schema engine) applies NEW migrations on app update, and
  // scripts/desktop-bootstrap.js hashes the first-run password with bcryptjs
  // (Next bundles bcryptjs into server chunks, so the standalone lacks it).
  // Ship their full dependency closure: copying only node_modules/prisma and
  // @prisma/engines (v0.1.6) left out @prisma/debug & co, so `migrate deploy`
  // crashed and an updated app silently kept the OLD schema.
  for (const name of depClosure(projectRoot, ['prisma', 'bcryptjs'])) {
    items.push([`node_modules/${name}`, `node_modules/${name}`]);
  }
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
    path.join(appRoot, 'node_modules/prisma/build/index.js'),
    path.join(appRoot, 'node_modules/@prisma/engines'),
  ];
  materializeEscapingLinks(appRoot, projectRoot, path.join(appRoot, '.next', 'standalone'));
  assertSymlinksInside(appRoot);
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
exports._materializeEscapingLinks = materializeEscapingLinks; // test hook
