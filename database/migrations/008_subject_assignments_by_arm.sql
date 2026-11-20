USE cbt_system;

DROP PROCEDURE IF EXISTS restore_subject_assignments_by_arm;
DELIMITER $$

CREATE PROCEDURE restore_subject_assignments_by_arm()
BEGIN
  DECLARE previous_safe_updates INT DEFAULT @@SQL_SAFE_UPDATES;
  SET SQL_SAFE_UPDATES = 0;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'subject_class_junction'
       AND column_name = 'class_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'subject_class_junction'
       AND column_name = 'class_arm_id'
  ) THEN
    DROP TEMPORARY TABLE IF EXISTS _subject_class_assignments;
    CREATE TEMPORARY TABLE _subject_class_assignments AS
      SELECT subject_id, class_id FROM subject_class_junction;

    ALTER TABLE subject_class_junction
      ADD COLUMN class_arm_id INT NULL AFTER subject_id;
    UPDATE subject_class_junction j
    JOIN _subject_class_assignments old
      ON old.subject_id = j.subject_id AND old.class_id = j.class_id
    JOIN class_arm ca ON ca.class_id = old.class_id
       SET j.class_arm_id = ca.class_arm_id
     WHERE ca.class_arm_id = (
       SELECT MIN(first_arm.class_arm_id)
         FROM class_arm first_arm
        WHERE first_arm.class_id = old.class_id
     );
    ALTER TABLE subject_class_junction
      DROP FOREIGN KEY fk_scj_class,
      DROP INDEX uq_subject_class,
      DROP COLUMN class_id,
      MODIFY class_arm_id INT NOT NULL,
      ADD CONSTRAINT uq_subject_class_arm UNIQUE (subject_id, class_arm_id),
      ADD CONSTRAINT fk_scj_class_arm FOREIGN KEY (class_arm_id)
        REFERENCES class_arm(class_arm_id) ON DELETE CASCADE;
    INSERT INTO subject_class_junction (subject_id, class_arm_id)
      SELECT old.subject_id, ca.class_arm_id
        FROM _subject_class_assignments old
        JOIN class_arm ca ON ca.class_id = old.class_id
       WHERE ca.class_arm_id <> (
         SELECT MIN(first_arm.class_arm_id)
           FROM class_arm first_arm
          WHERE first_arm.class_id = old.class_id
       );
    DROP TEMPORARY TABLE _subject_class_assignments;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'optional_subject_class_junction'
       AND column_name = 'class_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'optional_subject_class_junction'
       AND column_name = 'class_arm_id'
  ) THEN
    DROP TEMPORARY TABLE IF EXISTS _optional_subject_class_assignments;
    CREATE TEMPORARY TABLE _optional_subject_class_assignments AS
      SELECT subject_id, class_id FROM optional_subject_class_junction;

    ALTER TABLE optional_subject_class_junction
      ADD COLUMN class_arm_id INT NULL AFTER subject_id;
    UPDATE optional_subject_class_junction j
    JOIN _optional_subject_class_assignments old
      ON old.subject_id = j.subject_id AND old.class_id = j.class_id
    JOIN class_arm ca ON ca.class_id = old.class_id
       SET j.class_arm_id = ca.class_arm_id
     WHERE ca.class_arm_id = (
       SELECT MIN(first_arm.class_arm_id)
         FROM class_arm first_arm
        WHERE first_arm.class_id = old.class_id
     );
    ALTER TABLE optional_subject_class_junction
      DROP FOREIGN KEY fk_oscj_class,
      DROP INDEX uq_optional_subject_class,
      DROP COLUMN class_id,
      MODIFY class_arm_id INT NOT NULL,
      ADD CONSTRAINT uq_optional_subject_class_arm UNIQUE (subject_id, class_arm_id),
      ADD CONSTRAINT fk_oscj_class_arm FOREIGN KEY (class_arm_id)
        REFERENCES class_arm(class_arm_id) ON DELETE CASCADE;
    INSERT INTO optional_subject_class_junction (subject_id, class_arm_id)
      SELECT old.subject_id, ca.class_arm_id
        FROM _optional_subject_class_assignments old
        JOIN class_arm ca ON ca.class_id = old.class_id
       WHERE ca.class_arm_id <> (
         SELECT MIN(first_arm.class_arm_id)
           FROM class_arm first_arm
          WHERE first_arm.class_id = old.class_id
       );
    DROP TEMPORARY TABLE _optional_subject_class_assignments;
  END IF;

  SET SQL_SAFE_UPDATES = previous_safe_updates;
END$$

CALL restore_subject_assignments_by_arm()$$
DROP PROCEDURE restore_subject_assignments_by_arm$$
DELIMITER ;


SET SQL_SAFE_UPDATES = 0;

UPDATE exam_attempts
SET released_at = UTC_TIMESTAMP()
WHERE released_at IS NULL
  AND status = 'submitted';

SET SQL_SAFE_UPDATES = 1;