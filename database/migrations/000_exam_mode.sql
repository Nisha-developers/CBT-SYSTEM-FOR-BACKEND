-- Upgrade an EXISTING database to support exam mode (new installs get this from mysql.sql).
USE cbt_system;

ALTER TABLE exam_attempts
  ADD COLUMN released_at DATETIME NULL,
  ADD COLUMN released_by INT NULL,
  ADD CONSTRAINT fk_attempt_released FOREIGN KEY (released_by) REFERENCES admin(id) ON DELETE SET NULL;

CREATE INDEX idx_attempt_unreleased ON exam_attempts(student_id, released_at);

-- Attempts that were already submitted before this upgrade must not lock students out.
UPDATE exam_attempts SET released_at = COALESCE(submitted_at, NOW()) WHERE status = 'submitted' AND released_at IS NULL;