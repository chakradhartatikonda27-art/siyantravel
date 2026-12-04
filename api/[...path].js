import { createRequestHandler } from '../server.js';

const handler = createRequestHandler({ seed: true });

export default function apiHandler(req, res) {
  return handler(req, res);
}
