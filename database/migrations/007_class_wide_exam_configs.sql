USE cbt_system;

SET @previous_sql_safe_updates = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

-- Existing class-arm configurations are collapsed by keeping the oldest config
-- ID per subject/class/term/type. Attempts, scores, and questions attached only
-- to discarded configs are deleted with those configs.
DROP TEMPORARY TABLE IF EXISTS _obj_discarded_configs;
DROP TEMPORARY TABLE IF EXISTS _theory_discarded_configs;
DROP TEMPORARY TABLE IF EXISTS _obj_discarded_questions;
DROP TEMPORARY TABLE IF EXISTS _theory_discarded_questions;
DROP TEMPORARY TABLE IF EXISTS _fully_released_classes;

CREATE TEMPORARY TABLE _obj_discarded_configs AS
SELECT e.exam_config_id AS discard_id
  FROM exam_config_obj e
  JOIN class_arm ca ON ca.class_arm_id = e.class_arm_id
 WHERE e.exam_config_id > (
   SELECT MIN(other.exam_config_id)
     FROM exam_config_obj other
     JOIN class_arm other_ca ON other_ca.class_arm_id = other.class_arm_id
    WHERE other.subject_kind = e.subject_kind
      AND other.subject_id = e.subject_id
      AND other.term_id = e.term_id
      AND other_ca.class_id = ca.class_id
 );

CREATE TEMPORARY TABLE _theory_discarded_configs AS
SELECT e.exam_config_id AS discard_id
  FROM exam_config_theory e
  JOIN class_arm ca ON ca.class_arm_id = e.class_arm_id
 WHERE e.exam_config_id > (
   SELECT MIN(other.exam_config_id)
     FROM exam_config_theory other
     JOIN class_arm other_ca ON other_ca.class_arm_id = other.class_arm_id
    WHERE other.subject_kind = e.subject_kind
      AND other.subject_id = e.subject_id
      AND other.term_id = e.term_id
      AND other_ca.class_id = ca.class_id
 );

CREATE TEMPORARY TABLE _obj_discarded_questions AS
SELECT question_id FROM exam_obj_questions
 WHERE exam_config_id IN (SELECT discard_id FROM _obj_discarded_configs);
CREATE TEMPORARY TABLE _theory_discarded_questions AS
SELECT question_id FROM exam_theory_questions
 WHERE exam_config_id IN (SELECT discard_id FROM _theory_discarded_configs);

DELETE at FROM exam_attempts at
JOIN _obj_discarded_configs d ON d.discard_id = at.exam_config_id
WHERE at.exam_type = 'OBJ';
DELETE at FROM exam_attempts at
JOIN _theory_discarded_configs d ON d.discard_id = at.exam_config_id
WHERE at.exam_type = 'THEORY';
DELETE FROM results_obj WHERE exam_config_id IN (SELECT discard_id FROM _obj_discarded_configs);
DELETE FROM results_theory WHERE exam_config_id IN (SELECT discard_id FROM _theory_discarded_configs);
DELETE FROM exam_config_obj WHERE exam_config_id IN (SELECT discard_id FROM _obj_discarded_configs);
DELETE FROM exam_config_theory WHERE exam_config_id IN (SELECT discard_id FROM _theory_discarded_configs);
DELETE q FROM obj_questions q
JOIN _obj_discarded_questions d ON d.question_id = q.id
LEFT JOIN exam_obj_questions l ON l.question_id = q.id
WHERE l.question_id IS NULL;
DELETE q FROM theory_questions q
JOIN _theory_discarded_questions d ON d.question_id = q.id
LEFT JOIN exam_theory_questions l ON l.question_id = q.id
WHERE l.question_id IS NULL;

DROP TEMPORARY TABLE _obj_discarded_configs;
DROP TEMPORARY TABLE _theory_discarded_configs;
DROP TEMPORARY TABLE _obj_discarded_questions;
DROP TEMPORARY TABLE _theory_discarded_questions;

ALTER TABLE exam_config_obj ADD COLUMN class_id INT NULL AFTER subject_id;
UPDATE exam_config_obj e
JOIN class_arm ca ON ca.class_arm_id = e.class_arm_id
SET e.class_id = ca.class_id;
ALTER TABLE exam_config_obj
  DROP FOREIGN KEY fk_eco_class_arm,
  DROP INDEX uq_exam_config_obj,
  DROP COLUMN class_arm_id,
  MODIFY class_id INT NOT NULL,
  ADD CONSTRAINT uq_exam_config_obj UNIQUE (subject_kind, subject_id, class_id, term_id),
  ADD CONSTRAINT fk_eco_class FOREIGN KEY (class_id) REFERENCES class(class_id) ON DELETE RESTRICT;

ALTER TABLE exam_config_theory ADD COLUMN class_id INT NULL AFTER subject_id;
UPDATE exam_config_theory e
JOIN class_arm ca ON ca.class_arm_id = e.class_arm_id
SET e.class_id = ca.class_id;
ALTER TABLE exam_config_theory
  DROP FOREIGN KEY fk_ect_class_arm,
  DROP INDEX uq_exam_config_theory,
  DROP COLUMN class_arm_id,
  MODIFY class_id INT NOT NULL,
  ADD CONSTRAINT uq_exam_config_theory UNIQUE (subject_kind, subject_id, class_id, term_id),
  ADD CONSTRAINT fk_ect_class FOREIGN KEY (class_id) REFERENCES class(class_id) ON DELETE RESTRICT;

-- Preserve a prior release only when every arm in that class was released.
-- Partial releases are withheld to avoid publishing results for unreleased arms.
ALTER TABLE result_releases ADD COLUMN class_id INT NULL AFTER id;
UPDATE result_releases r
JOIN class_arm ca ON ca.class_arm_id = r.class_arm_id
SET r.class_id = ca.class_id;
CREATE TEMPORARY TABLE _fully_released_classes AS
SELECT r.class_id, r.term_id
  FROM result_releases r
 GROUP BY r.class_id, r.term_id
HAVING COUNT(DISTINCT r.class_arm_id) = (
  SELECT COUNT(*) FROM class_arm ca WHERE ca.class_id = r.class_id
);
DELETE r FROM result_releases r
LEFT JOIN _fully_released_classes f ON f.class_id = r.class_id AND f.term_id = r.term_id
WHERE f.class_id IS NULL;
DELETE older FROM result_releases older
JOIN result_releases newer
  ON newer.class_id = older.class_id
 AND newer.term_id = older.term_id
 AND newer.id < older.id;
ALTER TABLE result_releases
  DROP FOREIGN KEY fk_rr_class_arm,
  DROP INDEX uq_release,
  DROP COLUMN class_arm_id,
  MODIFY class_id INT NOT NULL,
  ADD CONSTRAINT uq_release UNIQUE (class_id, term_id),
  ADD CONSTRAINT fk_rr_class FOREIGN KEY (class_id) REFERENCES class(class_id) ON DELETE CASCADE;
DROP TEMPORARY TABLE _fully_released_classes;

SET SQL_SAFE_UPDATES = @previous_sql_safe_updates;
