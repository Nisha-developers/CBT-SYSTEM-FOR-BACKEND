USE cbt_system;

SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_obj'
       AND column_name = 'mark_per_question') > 0,
    'ALTER TABLE exam_config_obj RENAME COLUMN mark_per_question TO percentage_marks',
    IF(
        (SELECT COUNT(*)
         FROM information_schema.columns
         WHERE table_schema = DATABASE()
           AND table_name = 'exam_config_obj'
           AND column_name = 'percentage_mark') > 0,
        'ALTER TABLE exam_config_obj RENAME COLUMN percentage_mark TO percentage_marks',
        'SELECT "OBJ percentage_marks already present" AS message'
    )
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
