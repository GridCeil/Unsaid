import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';

const hopHeaders = new Set([
  'connection',
  'expect',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function forwardedHeaders(headers) {
  const connectionHeaders = new Set((headers.connection || '').toLowerCase().split(',').map(name => name.trim()));
  return Object.fromEntries(Object.entries(headers).filter(([name]) =>
    !hopHeaders.has(name) && !connectionHeaders.has(name)
    && name !== 'forwarded' && name !== 'x-real-ip' && !name.startsWith('x-forwarded-'),
  ));
}

async function listen(server, port) {
  const listening = once(server, 'listening');
  server.listen(port, '127.0.0.1');
  await listening;
}

function closeServer(server) {
  return new Promise(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

export async function startLocalHttps({ webPort, httpsPort, socketPath, key, cert }) {
  const authority = `localhost:${httpsPort}`;
  const redirectServer = http.createServer((request, response) => {
    if (!request.url?.startsWith('/')) {
      response.writeHead(400).end();
      return;
    }
    // The fixed authority also keeps a path beginning with // on localhost.
    response.writeHead(308, { Location: `https://${authority}${request.url}` }).end();
  });
  const tlsServer = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, (request, response) => {
    if (!request.url?.startsWith('/')) {
      response.writeHead(400).end();
      return;
    }
    const upstream = http.request({
      socketPath,
      method: request.method,
      path: request.url,
      agent: false,
      headers: {
        ...forwardedHeaders(request.headers),
        host: authority,
        'x-forwarded-for': '127.0.0.1',
      },
    }, upstreamResponse => {
      response.writeHead(upstreamResponse.statusCode, forwardedHeaders(upstreamResponse.headers));
      upstreamResponse.on('error', () => response.destroy());
      upstreamResponse.pipe(response);
    });
    upstream.setTimeout(30000, () => upstream.destroy(new Error('Local web server timed out.')));
    upstream.on('error', () => {
      if (response.headersSent) {
        response.destroy();
      } else if (!response.destroyed) {
        response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Local web server unavailable.');
      }
    });
    request.on('error', () => upstream.destroy());
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });

  async function close() {
    await Promise.all([closeServer(redirectServer), closeServer(tlsServer)]);
  }

  try {
    await listen(tlsServer, httpsPort);
    await listen(redirectServer, webPort);
  } catch (error) {
    await close();
    throw error;
  }
  return { close };
}
