const express = require('express');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const app = express();
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';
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

async function fetchUserFromUserService(userId, authorizationHeader) {
  const response = await fetch(`${USER_SERVICE_URL}/internal/users/${userId}`, {
    method: 'GET',
    headers: {
      Authorization: authorizationHeader,
    },
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.error || 'User Service request failed');
    error.status = response.status;
    throw error;
  }

  return data.user;
}

app.get('/health', (req, res) => {
  res.json({ service: 'event-service', status: 'ok' });
});

app.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, title, description, location, event_date, organizer_id, created_at
       FROM events.events
       ORDER BY id ASC`
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not fetch events' });
  }
});

app.post('/', authenticate, requireOrganizer, async (req, res) => {
  try {
    const { title, description, location, event_date } = req.body;

    if (!title || !location || !event_date) {
      return res.status(400).json({ error: 'title, location and event_date are required' });
    }

    // Service-to-service JWT forwarding:
    // Event Service verifies organizer identity through User Service.
    const organizer = await fetchUserFromUserService(req.user.id, req.headers.authorization);

    const result = await pool.query(
      `INSERT INTO events.events (title, description, location, event_date, organizer_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [title, description || null, location, event_date, req.user.id]
    );

    const event = result.rows[0];

    await writeAuditLog(
      req.user.id,
      'event_created',
      'event',
      event.id,
      `Event ${event.id} created by ${organizer.email}`
    );

    res.status(201).json({
      ...event,
      organizer_checked_by: 'user-service',
    });
  } catch (err) {
    console.error(err);

    if (err.status === 401) {
      return res.status(401).json({ error: 'JWT rejected by User Service' });
    }

    res.status(500).json({ error: 'Could not create event' });
  }
});

app.put('/:id', authenticate, requireOrganizer, async (req, res) => {
  try {
    const eventId = req.params.id;
    const { title, description, location, event_date } = req.body;

    const existing = await pool.query(
      'SELECT id, organizer_id FROM events.events WHERE id = $1',
      [eventId]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const event = existing.rows[0];

    if (req.user.role !== 'admin' && Number(event.organizer_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'You can update only your own events' });
    }

    const result = await pool.query(
      `UPDATE events.events
       SET title = COALESCE($1, title),
           description = COALESCE($2, description),
           location = COALESCE($3, location),
           event_date = COALESCE($4, event_date)
       WHERE id = $5
       RETURNING *`,
      [title || null, description || null, location || null, event_date || null, eventId]
    );

    await writeAuditLog(
      req.user.id,
      'event_updated',
      'event',
      Number(eventId),
      `Event ${eventId} updated`
    );

    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not update event' });
  }
});

app.delete('/:id', authenticate, requireOrganizer, async (req, res) => {
  try {
    const eventId = req.params.id;

    const existing = await pool.query(
      'SELECT id, organizer_id FROM events.events WHERE id = $1',
      [eventId]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const event = existing.rows[0];

    if (req.user.role !== 'admin' && Number(event.organizer_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'You can delete only your own events' });
    }

    await pool.query('DELETE FROM events.events WHERE id = $1', [eventId]);

    await writeAuditLog(
      req.user.id,
      'event_deleted',
      'event',
      Number(eventId),
      `Event ${eventId} deleted`
    );

    res.json({ deleted: true, id: Number(eventId) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not delete event' });
  }
});

// Internal endpoint used by other services.
// It verifies the forwarded JWT token and returns event ownership information.
app.get('/internal/events/:id', authenticate, async (req, res) => {
  try {
    const eventId = req.params.id;

    const result = await pool.query(
      'SELECT id, title, organizer_id FROM events.events WHERE id = $1',
      [eventId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    res.json({
      event: result.rows[0],
      checked_by: 'event-service',
      authenticated_user: {
        id: req.user.id,
        email: req.user.email,
        role: req.user.role,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not fetch event internally' });
  }
});

app.listen(3002, () => {
  console.log('Event Service running on port 3002');
});
