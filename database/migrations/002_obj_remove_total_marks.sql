USE cbt_system;

-- Remove the legacy score cap now that OBJ marks are derived from percentage_mark.
SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.table_constraints
     WHERE constraint_schema = DATABASE()
       AND table_name = 'exam_config_obj'
       AND constraint_name = 'chk_eco_mark') > 0,
    'ALTER TABLE exam_config_obj DROP CHECK chk_eco_mark',
    'SELECT "OBJ mark check already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_obj'
       AND column_name = 'mark') > 0,
    'ALTER TABLE exam_config_obj DROP COLUMN mark',
    'SELECT "OBJ mark already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_obj'
       AND column_name = 'total_marks') > 0,
    'ALTER TABLE exam_config_obj DROP COLUMN total_marks',
    'SELECT "OBJ total_marks already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @sql = IF(
    (SELECT COUNT(*)
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'exam_config_obj'
       AND column_name = 'new_column_name') > 0,
    'ALTER TABLE exam_config_obj DROP COLUMN new_column_name',
    'SELECT "Legacy OBJ column already absent" AS message'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
