USE cbt_system;

-- Keep the existing theory weighting while removing score-cap and per-question mark fields.
SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND column_name = 'mark_per_question') > 0
    AND
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND column_name = 'percentage_marks') = 0,
    'ALTER TABLE exam_config_theory RENAME COLUMN mark_per_question TO percentage_marks',
    'SELECT "Theory percentage_marks already present" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND column_name = 'mark_per_question') > 0,
    'ALTER TABLE exam_config_theory DROP COLUMN mark_per_question',
    'SELECT "Legacy theory mark_per_question already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.table_constraints
     WHERE constraint_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND constraint_name = 'chk_ect_mark') > 0,
    'ALTER TABLE exam_config_theory DROP CHECK chk_ect_mark',
    'SELECT "Legacy theory mark check already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND column_name = 'mark') > 0,
    'ALTER TABLE exam_config_theory DROP COLUMN mark',
    'SELECT "Theory mark already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND column_name = 'total_marks') > 0,
    'ALTER TABLE exam_config_theory DROP COLUMN total_marks',
    'SELECT "Theory total_marks already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND column_name = 'pass_mark') > 0,
    'ALTER TABLE exam_config_theory DROP COLUMN pass_mark',
    'SELECT "Theory pass_mark already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_theory_questions'
       AND column_name = 'marks') > 0,
    'ALTER TABLE exam_theory_questions DROP COLUMN marks',
    'SELECT "Theory question marks already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_theory_questions'
       AND column_name = 'mark') > 0,
    'ALTER TABLE exam_theory_questions DROP COLUMN mark',
    'SELECT "Legacy theory question mark already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.table_constraints
     WHERE constraint_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND constraint_name = 'chk_ect_percentage') = 0,
    'ALTER TABLE exam_config_theory ADD CONSTRAINT chk_ect_percentage CHECK (percentage_marks BETWEEN 10 AND 90)',
    'SELECT "Theory percentage check already present" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

DROP TRIGGER IF EXISTS trg_check_obj_score_insert;
DROP TRIGGER IF EXISTS trg_check_obj_score_update;
DROP TRIGGER IF EXISTS trg_check_theory_score_insert;
DROP TRIGGER IF EXISTS trg_check_theory_score_update;

DELIMITER $$

CREATE TRIGGER trg_check_obj_score_insert BEFORE INSERT ON results_obj FOR EACH ROW
BEGIN
  DECLARE max_mark DECIMAL(6,2);
  SELECT percentage_marks INTO max_mark FROM exam_config_obj WHERE exam_config_id = NEW.exam_config_id;
  IF NEW.score > max_mark THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Score exceeds exam maximum mark';
  END IF;
END$$

CREATE TRIGGER trg_check_obj_score_update BEFORE UPDATE ON results_obj FOR EACH ROW
BEGIN
  DECLARE max_mark DECIMAL(6,2);
  SELECT percentage_marks INTO max_mark FROM exam_config_obj WHERE exam_config_id = NEW.exam_config_id;
  IF NEW.score > max_mark THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Score exceeds exam maximum mark';
  END IF;
END$$

CREATE TRIGGER trg_check_theory_score_insert BEFORE INSERT ON results_theory FOR EACH ROW
BEGIN
  DECLARE max_mark DECIMAL(6,2);
  SELECT percentage_marks INTO max_mark FROM exam_config_theory WHERE exam_config_id = NEW.exam_config_id;
  IF NEW.score > max_mark THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Score exceeds exam maximum mark';
  END IF;
END$$

CREATE TRIGGER trg_check_theory_score_update BEFORE UPDATE ON results_theory FOR EACH ROW
BEGIN
  DECLARE max_mark DECIMAL(6,2);
  SELECT percentage_marks INTO max_mark FROM exam_config_theory WHERE exam_config_id = NEW.exam_config_id;
  IF NEW.score > max_mark THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Score exceeds exam maximum mark';
  END IF;
END$$

DELIMITER ;
