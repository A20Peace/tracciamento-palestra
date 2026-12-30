const crypto = require('node:crypto');

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const password = process.env.SYNC_PASSWORD;
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!password || !redisUrl || !redisToken) return res.status(503).json({ error: 'Cloud sync is not configured.' });
  if (!safeEqual(req.headers['x-sync-password'], password)) return res.status(401).json({ error: 'Unauthorized.' });
  if (req.method !== 'GET' && req.method !== 'PUT') {
    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  try {
    if (req.method === 'GET') {
      const response = await fetch(`${redisUrl.replace(/\/$/, '')}/get/forgia:workspace`, {
        headers: { Authorization: `Bearer ${redisToken}` }
      });
      if (!response.ok) return res.status(502).json({ error: 'Upstash read failed.' });
      const result = await response.json();
      return res.status(200).json({ data: result.result ? JSON.parse(result.result) : null });
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || !Array.isArray(body.plans) || !Array.isArray(body.workouts) || !Array.isArray(body.measurements)) {
      return res.status(400).json({ error: 'Invalid workspace data.' });
    }
    const response = await fetch(`${redisUrl.replace(/\/$/, '')}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${redisToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['SET', 'forgia:workspace', JSON.stringify(body)])
    });
    if (!response.ok) return res.status(502).json({ error: 'Upstash write failed.' });
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('Forgia cloud API error', error);
    return res.status(500).json({ error: 'Cloud operation failed.' });
  }
};
