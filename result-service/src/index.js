const express = require('express');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const os = require('os');

const app = express();
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';
const EVENT_SERVICE_URL = process.env.EVENT_SERVICE_URL || 'http://event-service:3002';
const CACHE_ENABLED = String(process.env.CACHE_ENABLED || 'false') === 'true';
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10000);

const cache = new Map();

function authenticate(req, res, next) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing token' });
  }

  try {
    const token = header.split(' ')[1];
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function requireOrganizer(req, res, next) {
  if (!req.user || !['organizer', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Organizer role required' });
  }

  next();
}

async function writeAuditLog(userId, action, entityType, entityId, details) {
  try {
    await pool.query(
      `INSERT INTO audit.audit_logs (user_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId || null, action, entityType || null, entityId || null, details || null]
    );
  } catch (err) {
    console.error('Could not write audit log:', err.message);
  }
}

async function fetchEventFromEventService(eventId, authorizationHeader) {
  const response = await fetch(`${EVENT_SERVICE_URL}/internal/events/${eventId}`, {
    method: 'GET',
    headers: {
      Authorization: authorizationHeader,
    },
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.error || 'Event Service request failed');
    error.status = response.status;
    throw error;
  }

  return data.event;
}

function getCached(key) {
  if (!CACHE_ENABLED) return null;

  const item = cache.get(key);

  if (!item) return null;

  if (Date.now() > item.expiresAt) {
    cache.delete(key);
    return null;
  }

  return item.value;
}

function setCached(key, value) {
  if (!CACHE_ENABLED) return;

  cache.set(key, {
    value,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

function clearResultCache(eventId) {
  cache.delete(`results:${eventId}`);
}

app.get('/health', (req, res) => {
  res.json({
    service: 'result-service',
    status: 'ok',
    hostname: os.hostname(),
    cache_enabled: CACHE_ENABLED,
    cache_ttl_ms: CACHE_TTL_MS,
  });
});

app.get('/instance', (req, res) => {
  res.json({
    service: 'result-service',
    hostname: os.hostname(),
  });
});

app.get('/:eventId', async (req, res) => {
  try {
    const eventId = req.params.eventId;
    const cacheKey = `results:${eventId}`;
    const cached = getCached(cacheKey);

    if (cached) {
      return res.json({
        source: 'cache',
        hostname: os.hostname(),
        results: cached,
      });
    }

    const result = await pool.query(
      `SELECT id, event_id, participant_name, result_time, place, created_at
       FROM results.results
       WHERE event_id = $1
       ORDER BY place ASC, id ASC`,
      [eventId]
    );

    setCached(cacheKey, result.rows);

    res.json({
      source: 'database',
      hostname: os.hostname(),
      results: result.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not fetch results' });
  }
});

app.post('/', authenticate, requireOrganizer, async (req, res) => {
  try {
    const { event_id, participant_name, result_time, place } = req.body;

    if (!event_id || !participant_name || !result_time || place === undefined) {
      return res.status(400).json({
        error: 'event_id, participant_name, result_time and place are required',
      });
    }

    // Service-to-service JWT forwarding:
    // Result Service checks the event via Event Service.
    const event = await fetchEventFromEventService(event_id, req.headers.authorization);

    if (req.user.role !== 'admin' && Number(event.organizer_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'You can add results only for your own events' });
    }

    const result = await pool.query(
      `INSERT INTO results.results (event_id, participant_name, result_time, place)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [event_id, participant_name, result_time, place]
    );

    clearResultCache(event_id);

    await writeAuditLog(
      req.user.id,
      'result_created',
      'result',
      result.rows[0].id,
      `Result ${result.rows[0].id} created for event ${event_id}`
    );

    res.status(201).json({
      ...result.rows[0],
      event_checked_by: 'event-service',
    });
  } catch (err) {
    console.error(err);

    if (err.status === 404) {
      return res.status(404).json({ error: 'Event not found' });
    }

    if (err.status === 401) {
      return res.status(401).json({ error: 'JWT rejected by Event Service' });
    }

    res.status(500).json({ error: 'Could not create result' });
  }
});

app.listen(3003, () => {
  console.log('Result Service running on port 3003');
});
