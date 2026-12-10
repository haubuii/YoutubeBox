const { getDefaultConfig } = require('expo/metro-config');
const { createApp, startServer } = require('./server/index');

const config = getDefaultConfig(__dirname);
const isStaticExport = process.argv.includes('export');

// Auto-boot the Zero-DB HTTP + WebSocket Hub on port 3001 alongside Metro dev server only
if (!isStaticExport) {
  const apiApp = createApp();
  startServer(Number(process.env.PORT) || 3001, true);

  config.server = {
    ...config.server,
    enhanceMiddleware: (metroMiddleware) => {
      return (req, res, next) => {
        if (req.url && req.url.startsWith('/api/')) {
          return apiApp(req, res, next);
        }
        return metroMiddleware(req, res, next);
      };
    },
  };
}

module.exports = config;
