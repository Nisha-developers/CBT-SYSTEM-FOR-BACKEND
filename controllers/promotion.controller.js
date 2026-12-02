const promotionService = require('../services/promotion.service');
const { ok } = require('../utils/response');

const status = async (req, res) => ok(res, await promotionService.status());
const decisions = async (req, res) => ok(res, await promotionService.listDecisions());
const setDecisions = async (req, res) => ok(res, await promotionService.setDecisions(req.valid.body, req.user));
const classes = async (req, res) => ok(res, await promotionService.listClasses());
const setClassOrder = async (req, res) => ok(res, await promotionService.setClassOrder(req.valid.body, req.user));
const setExemption = async (req, res) => ok(res, await promotionService.setExemption(req.valid.body, req.user));
const removeExemption = async (req, res) => ok(res, await promotionService.removeExemption(req.valid.params, req.user));
const start = async (req, res) => ok(res, await promotionService.startNewSession(req.valid.body, req.user));
const idChanges = async (req, res) => ok(res, await promotionService.idChanges());
const graduates = async (req, res) => ok(res, await promotionService.listGraduates());
const deleteGraduates = async (req, res) => ok(res, await promotionService.deleteGraduates(req.valid.body, req.user));
const graduatesCsv = async (req, res) => {
  const csv = await promotionService.graduatesCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="graduates-results.csv"');
  res.send(`\uFEFF${csv}`);
};
const setShuffle = async (req, res) => ok(res, await promotionService.setShuffle(req.valid.body, req.user));
const removeShuffle = async (req, res) => ok(res, await promotionService.removeShuffle(req.valid.params, req.user));

module.exports = {
  status, decisions, setDecisions, classes, setClassOrder, setExemption, removeExemption,
  start, idChanges, graduates, deleteGraduates, graduatesCsv,setShuffle,removeShuffle
};