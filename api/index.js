import { createRequestHandler } from '../server.js';

const handler = createRequestHandler({ seed: true });

export default function apiHandler(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const p = url.searchParams.get('__path');
  if (p !== null) {
    url.searchParams.delete('__path');
    const qs = url.searchParams.toString();
    req.url = '/api/' + p + (qs ? '?' + qs : '');
  }
  return handler(req, res);
}
