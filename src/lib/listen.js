// Bind the till to this PC only. A second copy started at logon (or by a
// leftover task) must not dump a crash onto the screen — the first one is
// already taking money.
export function listenLoopback(app, port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = app.listen(Number(port), host);

    const onError = (error) => {
      server.off('listening', onListening);
      if (error.code === 'EADDRINUSE') {
        resolve(null);
        return;
      }
      reject(error);
    };

    const onListening = () => {
      server.off('error', onError);
      resolve(server);
    };

    server.once('error', onError);
    server.once('listening', onListening);
  });
}
