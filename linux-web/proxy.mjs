import http from 'node:http';

// C6, C34, C36: never propagate browser credentials, routing overrides, or private handoff headers.
function upstreamHeaders(req, upstream, upgrade) {
  const headers = { host: upstream.host, cookie: upstream.cookie };
  for (const name of ['accept', 'accept-language', 'accept-encoding', 'content-type', 'content-length',
    'user-agent', 'range', 'if-range', 'x-xhy-window', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest']) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  if (req.headers.origin) headers.origin = 'http://' + upstream.host;
  if (upgrade) {
    headers.connection = 'Upgrade';
    headers.upgrade = 'websocket';
    for (const key of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
      if (req.headers[key]) headers[key] = req.headers[key];
    }
  }
  return headers;
}

function outgoing(req, session, route, upgrade) {
  const request = http.request({
    socketPath: session.upstream.socketPath, path: route, method: req.method,
    headers: upstreamHeaders(req, session.upstream, upgrade), agent: false,
  });
  session.open.add(request);
  request.on('close', () => session.open.delete(request));
  return request;
}

export function forward(req, res, session, route, expire) {
  const upstream = outgoing(req, session, route, false);
  const stop = () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  };
  upstream.on('error', stop);
  res.once('close', () => upstream.destroy());
  upstream.on('response', reply => {
    reply.on('error', stop);
    if (reply.statusCode === 401 || reply.headers.location || reply.headers['set-cookie']) {
      reply.resume();
      res.writeHead(401).end();
      expire(session);
      return;
    }
    const headers = {};
    for (const name of ['content-type', 'content-encoding', 'content-length', 'content-disposition',
      'content-range', 'accept-ranges', 'content-security-policy', 'x-content-type-options']) {
      if (reply.headers[name] !== undefined) headers[name] = reply.headers[name];
    }
    res.writeHead(reply.statusCode, headers);
    reply.pipe(res);
  });
  req.pipe(upstream);
}

// C26, C36: keep the DSH channel intact, including its native websocket handshake.
export function forwardSocket(req, socket, head, session, route) {
  const upstream = outgoing(req, session, route, true);
  socket.on('error', () => socket.destroy());
  socket.on('close', () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
  upstream.on('response', reply => { reply.resume(); socket.destroy(); });
  upstream.on('upgrade', (reply, peer, extra) => {
    if (socket.destroyed || session.closed || !reply.headers['sec-websocket-accept']) {
      peer.destroy();
      socket.destroy();
      return;
    }
    session.open.add(peer);
    const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade'];
    for (const name of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
      if (reply.headers[name]) lines.push(name + ': ' + reply.headers[name]);
    }
    peer.on('error', () => socket.destroy());
    peer.on('close', () => { session.open.delete(peer); socket.destroy(); });
    socket.on('close', () => peer.destroy());
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    if (extra.length) socket.write(extra);
    if (head.length) peer.write(head);
    socket.pipe(peer).pipe(socket);
  });
  upstream.end();
}
