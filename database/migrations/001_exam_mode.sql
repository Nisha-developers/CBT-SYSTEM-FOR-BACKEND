-- Upgrade an EXISTING database to support exam mode (new installs get this from mysql.sql).
USE cbt_system;

ALTER TABLE exam_attempts
  ADD COLUMN released_at DATETIME NULL,
  ADD COLUMN released_by INT NULL,
  ADD CONSTRAINT fk_attempt_released FOREIGN KEY (released_by) REFERENCES admin(id) ON DELETE SET NULL;

CREATE INDEX idx_attempt_unreleased ON exam_attempts(student_id, released_at);

-- Attempts that were already submitted before this upgrade must not lock students out.
UPDATE exam_attempts SET released_at = COALESCE(submitted_at, NOW()) WHERE status = 'submitted' AND released_at IS NULL;

  UPDATE exam_attempts SET released_at = UTC_TIMESTAMP()
  WHERE released_at IS NULL AND status = 'submitted';



USE cbt_system;

-- Add released_at only if it does not exist
SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_attempts'
       AND column_name = 'released_at') = 0,
    'ALTER TABLE exam_attempts ADD COLUMN released_at DATETIME NULL',
    'SELECT "released_at already exists" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Add released_by only if it does not exist
SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_attempts'
       AND column_name = 'released_by') = 0,
    'ALTER TABLE exam_attempts ADD COLUMN released_by INT NULL',
    'SELECT "released_by already exists" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Add the foreign key only if it does not exist
SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.table_constraints
     WHERE constraint_schema = DATABASE()
       AND table_name = 'exam_attempts'
       AND constraint_name = 'fk_attempt_released') = 0,
    'ALTER TABLE exam_attempts
     ADD CONSTRAINT fk_attempt_released
     FOREIGN KEY (released_by) REFERENCES admin(id)
     ON DELETE SET NULL',
    'SELECT "Foreign key already exists" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Add the index only if it does not exist
SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_attempts'
       AND index_name = 'idx_attempt_unreleased') = 0,
    'CREATE INDEX idx_attempt_unreleased
     ON exam_attempts(student_id, released_at)',
    'SELECT "Index already exists" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Release old submitted attempts so they do not lock students out
UPDATE exam_attempts
SET released_at = COALESCE(submitted_at, UTC_TIMESTAMP())
WHERE status = 'submitted'
  AND released_at IS NULL;

ALTER TABLE `exam_config_obj`
RENAME COLUMN `mark_per_question` TO `percentage_marks`;
ALTER TABLE `exam_config_obj`
RENAME COLUMN `total_mark` TO `total_marks`;

alter table `exam_config_obj`
drop column `pass_mark`
   UPDATE exam_attempts SET ends_at = UTC_TIMESTAMP() - INTERVAL 1 HOUR
   WHERE status = 'in_progress' AND student_id = (SELECT id FROM students WHERE student_id = 'THE_STUDENT_ID');
   UPDATE exam_attempts SET released_at = UTC_TIMESTAMP() WHERE released_at IS NULL AND status = 'submitted';