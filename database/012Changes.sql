ALTER TABLE exam_attempts
ADD COLUMN student_session_family_id CHAR(36) NULL
AFTER exam_session_family_id;