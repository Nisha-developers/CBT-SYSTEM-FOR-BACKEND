// middleware/upload.middleware.js
const multer = require('multer');
const { CloudinaryStorage } = require('multer-storage-cloudinary');
const cloudinary = require('../config/cloudinary');
const { badRequest } = require('../utils/errors');

// ---------- existing PDF/DOCX import uploader (unchanged) ----------
const ALLOWED = {
  '.pdf': ['application/pdf'],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/octet-stream',
  ],
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 },
  fileFilter: (req, file, cb) => {
    const ext = (file.originalname.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
    if (!ALLOWED[ext] || !ALLOWED[ext].includes(file.mimetype)) {
      return cb(badRequest('Only PDF and Word (.docx) files are supported.'));
    }
    return cb(null, true);
  },
});

// ---------- NEW: question image uploader -> Cloudinary ----------
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const imageStorage = new CloudinaryStorage({
  cloudinary,
  params: async (req) => {
    const examId = req.valid?.params?.id || 'misc';
    return {
      folder: `cbt/question-images/${examId}`,
      allowed_formats: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
      transformation: [{ quality: 'auto', fetch_format: 'auto', width: 1600, crop: 'limit' }],
    };
  },
});

const questionImage = multer({
  storage: imageStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!IMAGE_MIMES.includes(file.mimetype)) {
      return cb(badRequest('Only JPG, PNG, WEBP or GIF images are allowed.'));
    }
    return cb(null, true);
  },
});

module.exports = {
  uploadSingle: upload.single('file'),
  uploadQuestionImage: questionImage.single('image'),
};