CREATE TABLE obj_passages (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  uid            VARCHAR(16)  NOT NULL,
  exam_config_id INT UNSIGNED NOT NULL,
  title          VARCHAR(255) DEFAULT NULL,
  body           TEXT         NOT NULL,
  is_compulsory  TINYINT(1)   NOT NULL DEFAULT 1,
  position       INT          NOT NULL DEFAULT 0,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_obj_passages_uid (uid),
  KEY idx_obj_passages_exam (exam_config_id),
  CONSTRAINT fk_obj_passages_exam FOREIGN KEY (exam_config_id)
    REFERENCES exam_config_obj (exam_config_id) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE obj_questions
  ADD COLUMN passage_id    INT UNSIGNED NULL     AFTER passage,
  ADD COLUMN is_true_false TINYINT(1)   NOT NULL DEFAULT 0 AFTER passage_id,
  ADD COLUMN position      INT          NOT NULL DEFAULT 0 AFTER is_true_false,
  ADD KEY idx_obj_questions_passage (passage_id),
  ADD CONSTRAINT fk_obj_questions_passage FOREIGN KEY (passage_id)
    REFERENCES obj_passages (id) ON DELETE SET NULL;

INSERT INTO obj_passages (uid, exam_config_id, title, body, is_compulsory, position)
SELECT CONCAT('p', SUBSTRING(MD5(CONCAT(l.exam_config_id, ':', q.passage)), 1, 12)),
       l.exam_config_id, NULL, q.passage, 1, 0
  FROM obj_questions q
  JOIN exam_obj_questions l ON l.question_id = q.id
 WHERE q.passage IS NOT NULL AND q.passage <> ''
 GROUP BY l.exam_config_id, q.passage;

UPDATE obj_questions q
  JOIN exam_obj_questions l ON l.question_id = q.id
  JOIN obj_passages p ON p.exam_config_id = l.exam_config_id AND p.body = q.passage
   SET q.passage_id = p.id
 WHERE q.passage IS NOT NULL AND q.passage <> '';

UPDATE obj_questions q
  JOIN exam_obj_questions l ON l.question_id = q.id
  JOIN exam_config_obj e ON e.exam_config_id = l.exam_config_id
   SET q.is_true_false = 1
 WHERE e.true_or_false = 1;









 ALTER TABLE obj_passages MODIFY uid VARCHAR(50) NOT NULL;

-- (Optional) widen the other uid columns too, so they all match newUid()
ALTER TABLE obj_questions      MODIFY uid VARCHAR(50) NOT NULL;
ALTER TABLE theory_questions   MODIFY uid VARCHAR(50) NOT NULL;
ALTER TABLE exam_config_obj    MODIFY uid VARCHAR(50) NOT NULL;
ALTER TABLE exam_config_theory MODIFY uid VARCHAR(50) NOT NULL;



USE cbt_system;

SET @old_safe := @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

-- 1. drop the old per-question marks column
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns
                WHERE table_schema = DATABASE() AND table_name = 'exam_theory_questions' AND column_name = 'marks') > 0,
              'ALTER TABLE exam_theory_questions DROP COLUMN marks',
              'SELECT "marks already removed" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns
                WHERE table_schema = DATABASE() AND table_name = 'exam_theory_questions' AND column_name = 'mark') > 0,
              'ALTER TABLE exam_theory_questions DROP COLUMN mark',
              'SELECT "mark already removed" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 2. result_releases: class_arm_id -> class_id
SET @legacy    := (SELECT COUNT(*) FROM information_schema.columns
                    WHERE table_schema = DATABASE() AND table_name = 'result_releases' AND column_name = 'class_arm_id');
SET @has_class := (SELECT COUNT(*) FROM information_schema.columns
                    WHERE table_schema = DATABASE() AND table_name = 'result_releases' AND column_name = 'class_id');

SET @sql = IF(@legacy > 0 AND @has_class = 0, 'ALTER TABLE result_releases ADD COLUMN class_id INT NULL AFTER id', 'SELECT "step a skipped" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF(@legacy > 0, 'UPDATE result_releases r JOIN class_arm ca ON ca.class_arm_id = r.class_arm_id SET r.class_id = ca.class_id', 'SELECT "step b skipped" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

DROP TEMPORARY TABLE IF EXISTS _full_rel;
SET @sql = IF(@legacy > 0,
  'CREATE TEMPORARY TABLE _full_rel AS
     SELECT r.class_id, r.term_id FROM result_releases r
      WHERE r.class_id IS NOT NULL
      GROUP BY r.class_id, r.term_id
     HAVING COUNT(DISTINCT r.class_arm_id) = (SELECT COUNT(*) FROM class_arm ca WHERE ca.class_id = r.class_id)',
  'SELECT "step c skipped" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF(@legacy > 0,
  'DELETE r FROM result_releases r LEFT JOIN _full_rel f ON f.class_id = r.class_id AND f.term_id = r.term_id WHERE f.class_id IS NULL',
  'SELECT "step d skipped" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF(@legacy > 0,
  'DELETE older FROM result_releases older JOIN result_releases newer
     ON newer.class_id = older.class_id AND newer.term_id = older.term_id AND newer.id < older.id',
  'SELECT "step e skipped" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
DROP TEMPORARY TABLE IF EXISTS _full_rel;

SET @fk := (SELECT constraint_name FROM information_schema.key_column_usage
             WHERE table_schema = DATABASE() AND table_name = 'result_releases'
               AND column_name = 'class_arm_id' AND referenced_table_name IS NOT NULL LIMIT 1);
SET @sql = IF(@fk IS NOT NULL, CONCAT('ALTER TABLE result_releases DROP FOREIGN KEY `', @fk, '`'), 'SELECT "no class_arm foreign key" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF(@legacy > 0 AND (SELECT COUNT(*) FROM information_schema.statistics
               WHERE table_schema = DATABASE() AND table_name = 'result_releases' AND index_name = 'uq_release') > 0,
              'ALTER TABLE result_releases DROP INDEX uq_release', 'SELECT "no old unique index" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF(@legacy > 0, 'ALTER TABLE result_releases DROP COLUMN class_arm_id', 'SELECT "step f skipped" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF(@legacy > 0, 'ALTER TABLE result_releases MODIFY class_id INT NOT NULL', 'SELECT "step g skipped" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics
                WHERE table_schema = DATABASE() AND table_name = 'result_releases' AND index_name = 'uq_release') = 0,
              'ALTER TABLE result_releases ADD CONSTRAINT uq_release UNIQUE (class_id, term_id)', 'SELECT "uq_release present" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.table_constraints
                WHERE constraint_schema = DATABASE() AND table_name = 'result_releases'
                  AND constraint_name = 'fk_rr_class' AND constraint_type = 'FOREIGN KEY') = 0,
              'ALTER TABLE result_releases ADD CONSTRAINT fk_rr_class FOREIGN KEY (class_id) REFERENCES class(class_id) ON DELETE CASCADE',
              'SELECT "fk_rr_class present" AS message');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET SQL_SAFE_UPDATES = @old_safe;