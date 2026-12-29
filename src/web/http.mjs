export async function readBody(req, limit = 16384) {
  if (Number(req.headers['content-length']) > limit) throw new Error('Body too large');
  let length = 0;
  const data = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new Error('Body too large');
    data.push(chunk);
  }
  return Buffer.concat(data).toString('utf8');
}

export async function jsonBody(req, limit) {
  const value = JSON.parse(await readBody(req, limit) || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
  return value;
}

export function uniqueParams(parameters) {
  if (new Set(parameters.keys()).size !== parameters.size) throw new Error('Ambiguous parameters');
  return Object.fromEntries(parameters);
}
