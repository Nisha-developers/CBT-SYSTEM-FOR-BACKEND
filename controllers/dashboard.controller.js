const dashboardService = require('../services/dashboard.service');
const activityService = require('../services/activity.service');
const { ok } = require('../utils/response');

const overview = async (req, res) => ok(res, await dashboardService.overview({ role: req.user.role }));
const activities = async (req, res) => ok(res, await activityService.list({ ...req.valid.query, role: req.user.role }));

module.exports = { overview, activities };
