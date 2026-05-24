const express = require('express');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const app = express();
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';
const EVENT_SERVICE_URL = process.env.EVENT_SERVICE_URL || 'http://event-service:3002';
const USER_SERVICE_URL = process.env.USER_SERVICE_URL || 'http://user-service:3005';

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

async function callServiceJson(url, authorizationHeader) {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: authorizationHeader,
    },
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.error || 'Service request failed');
    error.status = response.status;
    throw error;
  }

  return data;
}

async function fetchEventFromEventService(eventId, authorizationHeader) {
  const data = await callServiceJson(
    `${EVENT_SERVICE_URL}/internal/events/${eventId}`,
    authorizationHeader
  );

  return data.event;
}

async function fetchUserFromUserService(userId, authorizationHeader) {
  const data = await callServiceJson(
    `${USER_SERVICE_URL}/internal/users/${userId}`,
    authorizationHeader
  );

  return data.user;
}

async function writeAuditLog(userId, action, entityType, entityId, details) {
  try {
    await pool.query(
      `INSERT INTO audit.audit_logs (user_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId || null, action, entityType, entityId || null, details || null]
    );
  } catch (err) {
    console.error('Could not write audit log:', err.message);
  }
}

app.get('/health', (req, res) => {
  res.json({ service: 'registration-service', status: 'ok' });
});

app.post('/', authenticate, async (req, res) => {
  try {
    const { event_id } = req.body;

    if (!event_id) {
      return res.status(400).json({ error: 'event_id is required' });
    }

    // Service-to-service JWT forwarding:
    // Registration Service forwards the original JWT to Event Service.
    const event = await fetchEventFromEventService(event_id, req.headers.authorization);

    const existingRegistration = await pool.query(
      `SELECT id FROM registrations.registrations
       WHERE event_id = $1 AND user_id = $2`,
      [event_id, req.user.id]
    );

    if (existingRegistration.rows.length > 0) {
      return res.status(409).json({ error: 'User already registered for this event' });
    }

    const result = await pool.query(
      `INSERT INTO registrations.registrations (event_id, user_id, status)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [event_id, req.user.id, 'registered']
    );

    await writeAuditLog(
      req.user.id,
      'registration_created',
      'registration',
      result.rows[0].id,
      `User ${req.user.id} registered for event ${event_id}`
    );

    res.status(201).json({
      ...result.rows[0],
      event_checked_by: 'event-service',
      event_title: event.title
    });
  } catch (err) {
    console.error(err);

    if (err.status === 404) {
      return res.status(404).json({ error: 'Related resource not found' });
    }

    if (err.status === 401) {
      return res.status(401).json({ error: 'JWT rejected by internal service' });
    }

    res.status(500).json({ error: 'Could not create registration' });
  }
});

app.get('/:eventId', authenticate, requireOrganizer, async (req, res) => {
  try {
    const eventId = req.params.eventId;

    // Service-to-service JWT forwarding:
    // Registration Service forwards the original JWT to Event Service.
    const event = await fetchEventFromEventService(eventId, req.headers.authorization);

    if (req.user.role !== 'admin' && Number(event.organizer_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'You can view registrations only for your own events' });
    }

    const registrationsResult = await pool.query(
      `SELECT id, event_id, user_id, status, created_at
       FROM registrations.registrations
       WHERE event_id = $1
       ORDER BY created_at ASC`,
      [eventId]
    );

    const registrations = [];

    for (const registration of registrationsResult.rows) {
      // Service-to-service JWT forwarding:
      // Registration Service forwards the original JWT to User Service.
      const user = await fetchUserFromUserService(registration.user_id, req.headers.authorization);

      registrations.push({
        ...registration,
        name: user.name,
        email: user.email,
        user_checked_by: 'user-service'
      });
    }

    res.json({
      event_checked_by: 'event-service',
      users_checked_by: 'user-service',
      event_id: Number(eventId),
      registrations
    });
  } catch (err) {
    console.error(err);

    if (err.status === 404) {
      return res.status(404).json({ error: 'Related resource not found' });
    }

    if (err.status === 401) {
      return res.status(401).json({ error: 'JWT rejected by internal service' });
    }

    res.status(500).json({ error: 'Could not fetch registrations' });
  }
});

app.listen(3004, () => {
  console.log('Registration Service running on port 3004');
});
