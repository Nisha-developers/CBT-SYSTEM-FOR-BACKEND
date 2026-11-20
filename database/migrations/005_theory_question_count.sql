USE cbt_system;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.table_constraints
     WHERE constraint_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND constraint_name = 'chk_ect_total') > 0,
    'ALTER TABLE exam_config_theory DROP CHECK chk_ect_total',
    'SELECT "Theory question-count check already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_theory'
       AND column_name = 'total_question_set') > 0,
    'ALTER TABLE exam_config_theory DROP COLUMN total_question_set',
    'SELECT "Theory total_question_set already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
