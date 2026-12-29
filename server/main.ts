import { isBusy } from './assistant.ts';
import { clientCount } from './events.ts';
import { createApp } from './http.ts';

const PORT = Number(process.env.STRIMINGAN_PORT) || 4777;
/** Under systemd socket activation the listening socket is passed as file descriptor 3. */
const activated = process.env.LISTEN_PID === String(process.pid) && process.env.LISTEN_FDS === '1';

const { server, lastRequest } = createApp(PORT);
server.on('error', (error) => {
  console.error((error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${PORT} is taken. Is Strimingan already running?` : error);
  process.exit(1);
});
if (activated) server.listen({ fd: 3 });
else server.listen(PORT, '127.0.0.1');
server.on('listening', () => console.log(`Strimingan: http://127.0.0.1:${PORT}`));

if (activated) {
  // systemd starts the app again on the next visit, so it need not hold memory while unused.
  const IDLE = (Number(process.env.STRIMINGAN_IDLE_SECONDS) || 600) * 1000;
  setInterval(() => {
    if (clientCount() === 0 && !isBusy() && Date.now() - lastRequest() > IDLE) process.exit(0);
  }, Math.min(IDLE, 60_000));
}
process.on('SIGTERM', () => process.exit(0));
