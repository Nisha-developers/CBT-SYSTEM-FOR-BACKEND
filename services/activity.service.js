const activityModel = require('../models/activity.model');
const { dayLabel, timeAgo } = require('../utils/datetime');
const { ROLES } = require('../constants');

/**
 * Record an action. Never throws — an audit-log failure must not break the real action.
 * Pass `conn` to log inside an open transaction.
 */
async function log({ adminId = null, type = 'general', activity, description = null, conn = null }) {
  if (!activity || !String(activity).trim()) return;
  try {
    await activityModel.insert({ adminId, type, activity: String(activity).trim(), description }, conn);
  } catch (err) {
    console.error('Activity log failed:', err.message);
  }
}

const shape = (row) => ({
  id: row.id,
  type: row.type,
  title: row.activity,
  description: row.description || (row.admin_name ? `By ${row.admin_name}` : ''),
  time: timeAgo(row.created_at),
  date: dayLabel(row.created_at),
  createdAt: row.created_at,
});

async function list({ role = null, adminId = null, limit = 30, offset = 0 } = {}) {
  const excludeSuperAdmin = role !== ROLES.SUPER_ADMIN;
  const filter = { adminId, excludeSuperAdmin };
  const [rows, total] = await Promise.all([
    activityModel.list({ ...filter, limit, offset }),
    activityModel.count(filter),
  ]);
  return { activities: rows.map(shape), total, hasMore: offset + rows.length < total };
}

module.exports = { log, list };
