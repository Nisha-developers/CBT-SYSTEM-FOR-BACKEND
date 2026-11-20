USE cbt_system;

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
