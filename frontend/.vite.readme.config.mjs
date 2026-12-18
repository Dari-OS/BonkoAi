import base from './vite.config.ts';
export default async (env) => {
  const c = await base(env);
  c.server.proxy['/bonko'].headers = { origin: 'http://127.0.0.1:5173' };
  c.server.port = 5174;
  return c;
};
