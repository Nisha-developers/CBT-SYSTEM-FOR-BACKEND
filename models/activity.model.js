const pool = require('../config/db');

const db = (conn) => conn || pool;

async function insert({ adminId, type, activity, description }, conn) {
  await db(conn).execute(
    'INSERT INTO activities (admin_id, type, activity, description) VALUES (?, ?, ?, ?)',
    [adminId || null, type, activity, description || null]);
}

function filters({ adminId, excludeSuperAdmin }) {
  const conditions = [];
  const params = [];
  if (adminId) {
    conditions.push('a.admin_id = ?');
    params.push(adminId);
  }
  if (excludeSuperAdmin) conditions.push("(ad.role IS NULL OR ad.role <> 'super_admin')");
  return {
    where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

async function list({ adminId, excludeSuperAdmin = false, limit, offset }) {
  const { where, params } = filters({ adminId, excludeSuperAdmin });
  const [rows] = await pool.query(
    `SELECT a.id, a.type, a.activity, a.description, a.created_at, ad.full_name AS admin_name
       FROM activities a LEFT JOIN admin ad ON ad.id = a.admin_id
       ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  return rows;
}

async function count({ adminId, excludeSuperAdmin = false } = {}) {
  const { where, params } = filters({ adminId, excludeSuperAdmin });
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS c FROM activities a LEFT JOIN admin ad ON ad.id = a.admin_id ${where}`,
    params);
  return rows[0].c;
}

module.exports = { insert, list, count };
