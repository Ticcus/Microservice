const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const app = express();
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';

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

function createToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
    },
    JWT_SECRET,
    { expiresIn: '1h' }
  );
}

app.get('/health', (req, res) => {
  res.json({ service: 'auth-service', status: 'ok' });
});

app.post('/register', async (req, res) => {
  try {
    const { name, email, password, role } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email and password are required' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const normalizedRole = role || 'participant';
    const allowedRoles = ['participant', 'organizer', 'admin'];

    if (!allowedRoles.includes(normalizedRole)) {
      return res.status(400).json({ error: 'Invalid role' });
    }

    const existing = await pool.query(
      'SELECT id FROM auth.users WHERE email = $1',
      [email]
    );

    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Email already exists' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const result = await pool.query(
      `INSERT INTO auth.users (name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, email, role, created_at`,
      [name, email, passwordHash, normalizedRole]
    );

    const user = result.rows[0];
    const token = createToken(user);

    await writeAuditLog(
      user.id,
      'user_registered',
      'user',
      user.id,
      `User ${user.email} registered with role ${user.role}`
    );

    res.status(201).json({
      ...user,
      token,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not register user' });
  }
});

app.post('/login', async (req, res) => {
  let emailForAudit = null;

  try {
    const { email, password } = req.body;
    emailForAudit = email;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const result = await pool.query(
      'SELECT id, name, email, password_hash, role, created_at FROM auth.users WHERE email = $1',
      [email]
    );

    if (result.rows.length === 0) {
      await writeAuditLog(
        null,
        'user_login_failed',
        'user',
        null,
        `Login failed for ${emailForAudit}: user not found`
      );

      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = result.rows[0];
    const validPassword = await bcrypt.compare(password, user.password_hash);

    if (!validPassword) {
      await writeAuditLog(
        user.id,
        'user_login_failed',
        'user',
        user.id,
        `Login failed for ${user.email}: invalid password`
      );

      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = createToken(user);

    await writeAuditLog(
      user.id,
      'user_login_success',
      'user',
      user.id,
      `User ${user.email} logged in`
    );

    res.json({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      token,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not login' });
  }
});

app.listen(3001, () => {
  console.log('Auth Service running on port 3001');
});
