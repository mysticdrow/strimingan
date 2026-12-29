import type { ServerResponse } from 'node:http';
import type { ServerEvent } from '../shared/types.ts';

const clients = new Set<ServerResponse>();

export const clientCount = (): number => clients.size;

export function subscribe(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  response.write(': hello\n\n');
  clients.add(response);
  const ping = setInterval(() => response.write(': ping\n\n'), 25_000);
  response.on('close', () => {
    clearInterval(ping);
    clients.delete(response);
  });
}

export function emit(event: ServerEvent): void {
  for (const client of clients) client.write(`data: ${JSON.stringify(event)}\n\n`);
}
