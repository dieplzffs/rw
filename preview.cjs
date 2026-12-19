const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { networkInterfaces } = require('node:os');

const types = {
  '/index.html': 'text/html; charset=utf-8',
  '/style.css': 'text/css; charset=utf-8',
  '/multiplayer.css': 'text/css; charset=utf-8',
  '/multiplayer.js': 'text/javascript; charset=utf-8',
  '/trail.js': 'text/javascript; charset=utf-8',
  '/civilization.js': 'text/javascript; charset=utf-8',
  '/climate.js': 'text/javascript; charset=utf-8',
  '/life.js': 'text/javascript; charset=utf-8',
  '/generations.js': 'text/javascript; charset=utf-8',
  '/health.js': 'text/javascript; charset=utf-8',
  '/frame-timing.js': 'text/javascript; charset=utf-8',
  '/tutorial.js': 'text/javascript; charset=utf-8',
  '/audio.js': 'text/javascript; charset=utf-8',
  '/sim.js': 'text/javascript; charset=utf-8',
  '/illustration.js': 'text/javascript; charset=utf-8',
  '/abilities.js': 'text/javascript; charset=utf-8',
  '/combat-motion.js': 'text/javascript; charset=utf-8',
  '/roofs.js': 'text/javascript; charset=utf-8',
  '/art.js': 'text/javascript; charset=utf-8',
  '/lighting.js': 'text/javascript; charset=utf-8',
  '/app.js': 'text/javascript; charset=utf-8',
  '/apple-touch-icon.png': 'image/png'
};
const webRoot = path.join(__dirname, 'Colony', 'Web');
const appIcon = path.join(__dirname, 'Colony', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon.png');
function preview() {
  return http.createServer(async (request, response) => {
    let url;
    try { url = new URL(request.url, 'http://127.0.0.1'); }
    catch { response.writeHead(400).end(); return; }
    const name = url.pathname === '/' ? '/index.html' : url.pathname;
    if (name === '/healthz') {
      const online = request.socket.server.listenerCount('upgrade') > 0;
      response.writeHead(online ? 200 : 503, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    if (!Object.hasOwn(types, name)) { response.writeHead(404).end(); return; }
    if (name === '/multiplayer.js' && !request.socket.server.listenerCount('upgrade')) {
      response.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    try {
      const file = await fs.promises.readFile(name === '/apple-touch-icon.png' ? appIcon : path.join(webRoot, name));
      response.writeHead(200, { 'Content-Type': types[name], 'Cache-Control': 'no-store' }).end(file);
    } catch (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    }
  });
}
function lanAddress(preferred) {
  const privateIPv4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
  const candidates = Object.values(networkInterfaces()).flat().filter(address =>
    address.family === 'IPv4' && !address.internal && privateIPv4.test(address.address)).map(address => address.address);
  return preferred ? candidates.find(address => address === preferred) : candidates[0];
}
if (require.main === module) {
  const port = Number(process.env.PORT || 4173);
  const lan = process.argv[2] === '--lan';
  const cloud = process.argv[2] === '--cloud' || (!process.argv[2] && !!process.env.RAILWAY_SERVICE_ID);
  const host = cloud ? '0.0.0.0' : lan ? lanAddress(process.argv[3]) : '127.0.0.1';
  const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (cloud && (!volume || !path.isAbsolute(volume) || !fs.statSync(volume, { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error('Attach a persistent Railway volume for games.sqlite (RAILWAY_VOLUME_MOUNT_PATH).');
  }
  if (!host) {
    console.error('No matching local IPv4 address. Connect to Wi-Fi and try npm run iphone again.');
    process.exitCode = 1;
  } else {
    const server = preview();
    let hasWs = false;
    try { require.resolve('ws'); hasWs = true; } catch { /* Local preview also runs without dependencies. */ }
    if (cloud || (hasWs && process.getBuiltinModule?.('node:sqlite'))) {
      const database = cloud ? path.join(volume, 'games.sqlite') : undefined;
      const network = require('./server/rooms.cjs').attach(server, { database });
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
        server.close();
        await network.close();
      });
    } else {
      console.warn('Одиночная игра. Для мультиплеера установите Node.js 24 и выполните npm ci.');
    }
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? 'Address already in use. Use another PORT or close the existing preview.' : error.message);
      process.exitCode = 1;
    });
    server.listen(port, host, () => console.log('http://' + host + ':' + server.address().port));
  }
}
module.exports = preview;
