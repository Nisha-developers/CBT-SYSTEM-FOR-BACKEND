ALTER TABLE exam_attempts
  ADD COLUMN timer_state ENUM('running', 'paused')
    NOT NULL DEFAULT 'running',
  ADD COLUMN remaining_seconds INT UNSIGNED DEFAULT NULL,
  ADD COLUMN paused_at DATETIME DEFAULT NULL,
  ADD COLUMN last_heartbeat_at DATETIME DEFAULT NULL;