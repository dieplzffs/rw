const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { networkInterfaces } = require('node:os');

const types = {
  '/index.html': 'text/html; charset=utf-8',
  '/style.css': 'text/css; charset=utf-8',
  '/trail.js': 'text/javascript; charset=utf-8',
  '/audio.js': 'text/javascript; charset=utf-8',
  '/sim.js': 'text/javascript; charset=utf-8',
  '/art.js': 'text/javascript; charset=utf-8',
  '/lighting.js': 'text/javascript; charset=utf-8',
  '/app.js': 'text/javascript; charset=utf-8',
  '/apple-touch-icon.png': 'image/png'
};
const webRoot = path.join(__dirname, 'Colony', 'Web');
const appIcon = path.join(__dirname, 'Colony', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon.png');
function preview() {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const name = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!Object.hasOwn(types, name)) { response.writeHead(404).end(); return; }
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
  const host = lan ? lanAddress(process.argv[3]) : '127.0.0.1';
  if (!host) {
    console.error('No matching local IPv4 address. Connect to Wi-Fi and try npm run iphone again.');
    process.exitCode = 1;
  } else {
    const server = preview();
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? 'Address already in use. Use another PORT or close the existing preview.' : error.message);
      process.exitCode = 1;
    });
    server.listen(port, host, () => console.log('http://' + host + ':' + server.address().port));
  }
}
module.exports = preview;
