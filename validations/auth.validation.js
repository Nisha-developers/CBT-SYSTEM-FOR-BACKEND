const { z, strict, line, personName, email, username, password, uid } = require('./common');

const adminSignup = strict({ fullName: personName('Full name'), email, username, password });

const adminLogin = strict({
  emailOrUsername: z.string().trim().min(1, 'Email or username is required').max(254),
  password: z.string().min(1, 'Password is required').max(200),
});

const studentLogin = strict({
  admissionNumber: line('Student ID', 50),
  password: z.string().min(1, 'Password is required').max(200),
});
const adminResetPasswordParams = strict({
  token: z.string().length(64, 'Invalid reset token'),
});

const adminResetPasswordBody = strict({
  token: z.string().length(64, 'Invalid reset token'),
  newPassword: password,
  confirmPassword: z.string().min(1, 'Please confirm your new password').max(200),
}).refine((d) => d.newPassword === d.confirmPassword, {
  path: ['confirmPassword'],
  message: 'The two passwords do not match',
});
const adminForgotPassword = strict({
  email,
});

const changePassword = strict({ currentPassword: z.string().min(1).max(200), newPassword: password });

const adminCreate = strict({
  name: personName('Name'),
  email,
  username: username.optional(),
  role: z.enum(['Admin', 'Super Admin']).default('Admin'),
  password,
});

const adminUpdate = strict({
  name: personName('Name').optional(),
  email: email.optional(),
  role: z.enum(['Admin', 'Super Admin']).optional(),
  status: z.enum(['Active', 'Inactive']).optional(),
  password: password.optional().or(z.literal('')),
});

const adminParams = strict({ id: uid });

module.exports = { adminSignup,
   adminLogin, 
   studentLogin,
    changePassword, 
    adminCreate,
     adminUpdate, 
     adminParams,
     adminForgotPassword,
  adminResetPasswordParams,
  adminResetPasswordBody, 
    };
