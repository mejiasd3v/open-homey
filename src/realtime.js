import { Server } from 'socket.io';

export function realtime(server, homeyId, authenticate) {
  const io = new Server(server, {
    transports: ['websocket'], allowEIO3: true, serveClient: false, maxHttpBufferSize: 65536,
    pingInterval: 5000, pingTimeout: 8000,
  });
  const api = io.of('/api');
  // Authenticate the transport before it can join the event namespace.
  const sessions = new WeakSet();
  io.on('connection', socket => {
    socket.on('handshakeClient', (data, reply) => {
      if (typeof reply !== 'function') return;
      if (data?.homeyId !== homeyId || !authenticate(data.token)) {
        return reply({ error: 'unauthorized', error_description: 'Invalid credentials' });
      }
      sessions.add(socket.conn);
      reply(null, { namespace: '/api' });
    });
  });
  api.use((socket, next) => {
    if (!sessions.has(socket.conn)) return next(new Error('Unauthorized'));
    next();
  });
  api.on('connection', socket => {
    for (const action of ['subscribe', 'unsubscribe']) {
      socket.on(action, (uri, reply) => {
        const valid = typeof uri === 'string' &&
          /^homey:(manager:(devices|zones|flow|logic)|device:[a-f0-9-]{36})$/i.test(uri);
        if (valid) {
          if (action === 'subscribe') socket.join(uri);
          else socket.leave(uri);
        }
        if (typeof reply === 'function') reply(valid ? null : 'Unsupported URI', valid);
      });
    }
  });
  return {
    publish: (uri, event, data) => api.to(uri).emit(uri, event, data),
    close: () => io.close(),
  };
}
