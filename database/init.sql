CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS events;
CREATE SCHEMA IF NOT EXISTS results;

CREATE TABLE IF NOT EXISTS auth.users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(150) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(50) NOT NULL DEFAULT 'participant',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS events.events (
    id SERIAL PRIMARY KEY,
    title VARCHAR(150) NOT NULL,
    description TEXT,
    location VARCHAR(150),
    event_date TIMESTAMP,
    organizer_id INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS results.results (
    id SERIAL PRIMARY KEY,
    event_id INTEGER NOT NULL,
    participant_name VARCHAR(150) NOT NULL,
    result_time VARCHAR(50) NOT NULL,
    place INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO events.events (title, description, location, event_date, organizer_id)
VALUES
('Riga Spring Run', 'Demo running event', 'Riga', '2026-06-01 10:00:00', 1),
('Forest Orienteering Cup', 'Demo orienteering event', 'Sigulda', '2026-07-15 11:00:00', 1)
ON CONFLICT DO NOTHING;

INSERT INTO results.results (event_id, participant_name, result_time, place)
VALUES
(1, 'Demo Participant 1', '00:42:15', 1),
(1, 'Demo Participant 2', '00:45:30', 2),
(2, 'Demo Participant 3', '01:12:05', 1)
ON CONFLICT DO NOTHING;

CREATE SCHEMA IF NOT EXISTS registrations;
CREATE SCHEMA IF NOT EXISTS audit;

CREATE TABLE IF NOT EXISTS registrations.registrations (
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  status VARCHAR(50) NOT NULL DEFAULT 'registered',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT unique_event_user_registration UNIQUE (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS audit.audit_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(100),
  entity_id INTEGER,
  details TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
