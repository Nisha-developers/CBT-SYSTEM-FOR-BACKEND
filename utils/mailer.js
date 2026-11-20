// utils/mailer.js
const nodemailer = require('nodemailer');
const env = require('../config/env');

let transporter = null;

const getTransport = () => {
  if (transporter) return transporter;
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,        // true for 465, false for 587/25
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  return transporter;
};

// Verify SMTP at boot — logs a warning if credentials are wrong.
async function verifyTransport() {
  try {
    await getTransport().verify();
    console.log(' SMTP ready');
  } catch (err) {
    console.error('SMTP verification failed:', err.message);
  }
}

async function sendPasswordResetEmail({ to, fullName, resetUrl, ttlMinutes }) {
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Reset your admin password</h2>
      <p>Hi ${fullName || 'there'},</p>
      <p>You requested a password reset for your admin account.</p>
      <p style="margin:28px 0">
        <a href="${resetUrl}"
           style="background:#2563eb;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:600">
          Reset my password
        </a>
      </p>
      <p style="color:#666;font-size:13px">
        Or copy this link into your browser:<br>
        <a href="${resetUrl}" style="color:#2563eb;word-break:break-all">${resetUrl}</a>
      </p>
      <p style="color:#666;font-size:13px">This link expires in <b>${ttlMinutes} minutes</b> and can be used only once.</p>
      <p style="color:#666;font-size:13px">If this wasn't you, ignore this email — your password will not change.</p>
    </div>
  `;
  await getTransport().sendMail({
    from: env.SMTP_FROM,
    to,
    subject: 'Reset your admin password',
    html,
    text: `Reset your password: ${resetUrl}\nExpires in ${ttlMinutes} minutes.`,
  });
}
async function sendAdminInviteEmail({ to, fullName, roleLabel, actorName, loginUrl }) {
  const role = roleLabel || 'Admin';
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">You've been added as a ${role}</h2>
      <p>Hi ${fullName || 'there'},</p>
      <p>
        ${actorName ? `<b>${actorName}</b> has` : 'You have been'} added you to the
        CBT admin panel with the role of <b>${role}</b>.
      </p>
      <p>You can now sign in using your email and the password provided to you.</p>
      ${loginUrl ? `
      <p style="margin:28px 0">
        <a href="${loginUrl}"
           style="background:#2563eb;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:600">
          Go to admin panel
        </a>
      </p>` : ''}
      <p style="color:#666;font-size:13px">
        If you weren't expecting this, contact your super admin.
      </p>
    </div>
  `;
  await getTransport().sendMail({
    from: env.SMTP_FROM,
    to,
    subject: `You've been added as a ${role}`,
    html,
    text: `You have been added as a ${role} in the CBT admin panel.${loginUrl ? `\nLogin: ${loginUrl}` : ''}`,
  });
}

async function sendAdminUpdateEmail({ to, fullName, change, actorName, loginUrl }) {
  // change = { type: 'role'|'deactivated'|'reactivated'|'password', detail }
  const map = {
    role: {
      subject: 'Your admin role has been updated',
      heading: 'Your admin role has been updated',
      body: `Your role has been changed to <b>${change.detail}</b> by ${actorName || 'a super admin'}.`,
    },
    deactivated: {
      subject: 'Your admin account has been deactivated',
      heading: 'Your admin account has been deactivated',
      body: `Your admin account was deactivated by ${actorName || 'a super admin'}. You will not be able to sign in until it is reactivated.`,
    },
    reactivated: {
      subject: 'Your admin account has been reactivated',
      heading: 'Your admin account has been reactivated',
      body: `Your admin account was reactivated by ${actorName || 'a super admin'}. You can sign in again.`,
    },
    password: {
      subject: 'Your admin password was reset',
      heading: 'Your admin password was reset',
      body: `Your password was reset by ${actorName || 'a super admin'}. If this wasn't expected, contact your super admin immediately.`,
    },
  };
  const c = map[change.type];
  if (!c) return;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">${c.heading}</h2>
      <p>Hi ${fullName || 'there'},</p>
      <p>${c.body}</p>
      ${loginUrl ? `
      <p style="margin:28px 0">
        <a href="${loginUrl}"
           style="background:#2563eb;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:600">
          Go to admin panel
        </a>
      </p>` : ''}
      <p style="color:#666;font-size:13px">This is an automated notification.</p>
    </div>
  `;
  await getTransport().sendMail({
    from: env.SMTP_FROM,
    to,
    subject: c.subject,
    html,
    text: `${c.heading}\n\n${c.body.replace(/<[^>]+>/g, '')}`,
  });
}

async function sendAdminRemovedEmail({ to, fullName, actorName }) {
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px">
      <h2 style="color:#1a1a1a">Your admin access has been removed</h2>
      <p>Hi ${fullName || 'there'},</p>
      <p>
        Your access to the CBT admin panel was removed by
        ${actorName || 'a super admin'}. You can no longer sign in.
      </p>
      <p style="color:#666;font-size:13px">
        If you think this was a mistake, contact your super admin.
      </p>
    </div>
  `;
  await getTransport().sendMail({
    from: env.SMTP_FROM,
    to,
    subject: 'Your admin access has been removed',
    html,
    text: `Your access to the CBT admin panel was removed by ${actorName || 'a super admin'}.`,
  });
}

module.exports = { sendPasswordResetEmail, sendAdminInviteEmail, verifyTransport,   sendAdminUpdateEmail,
  sendAdminRemovedEmail};













