const router = require('express').Router();
const c = require('../controllers/promotion.controller');
const V = require('../validations/promotion.validation');
const { validate } = require('../middleware/validate.middleware');
const { asSuperAdmin } = require('../middleware/auth.middleware');

// Everything here is Super Admin only.
router.get('/status', asSuperAdmin, c.status);
router.post('/start', asSuperAdmin, validate({ body: V.start }), c.start);

router.get('/decisions', asSuperAdmin, c.decisions);
router.put('/decisions', asSuperAdmin, validate({ body: V.decisions }), c.setDecisions);

router.get('/classes', asSuperAdmin, c.classes);
router.put('/class-order', asSuperAdmin, validate({ body: V.classOrder }), c.setClassOrder);
router.put('/exemptions', asSuperAdmin, validate({ body: V.exemption }), c.setExemption);
router.delete('/exemptions/:classUid', asSuperAdmin, validate({ params: V.classParams }), c.removeExemption);

router.get('/id-changes', asSuperAdmin, c.idChanges);

router.get('/graduates', asSuperAdmin, c.graduates);
router.get('/graduates/export', asSuperAdmin, c.graduatesCsv);
router.delete('/graduates', asSuperAdmin, validate({ body: V.deleteGraduates }), c.deleteGraduates);
router.put('/shuffle', asSuperAdmin, validate({ body: V.shuffle }), c.setShuffle);
router.delete('/shuffle/:classUid', asSuperAdmin, validate({ params: V.classParams }), c.removeShuffle);

module.exports = router;