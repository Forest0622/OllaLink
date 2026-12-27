const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Watch the entire monorepo so @ollalink/protocol changes hot-reload cleanly
config.watchFolders = [monorepoRoot];

// Resolve packages from both app and workspace root node_modules
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

config.resolver.unstable_enablePackageExports = true;

// Allow TypeScript ESM relative `.js` specifiers (e.g. in @ollalink/protocol/src)
// to resolve to `.ts`/`.tsx` source files in Metro while keeping Node ESM dist valid.
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = defaultResolveRequest
    ? (ctx, name, plat) => defaultResolveRequest(ctx, name, plat)
    : (ctx, name, plat) => ctx.resolveRequest(ctx, name, plat);

  try {
    return resolve(context, moduleName, platform);
  } catch (err) {
    if (
      (moduleName.startsWith('./') || moduleName.startsWith('../')) &&
      moduleName.endsWith('.js')
    ) {
      return resolve(context, moduleName.slice(0, -3), platform);
    }
    throw err;
  }
};

module.exports = config;
