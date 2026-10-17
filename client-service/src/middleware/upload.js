'use strict';

const multer = require('multer');
const shared = require('@crm/shared');
const { MAX_FILE_BYTES } = require('../documents/service');

const receiveDocument = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 1, fieldSize: 16384, parts: 2 }
}).single('document');

function uploadDocument(req, res, next) {
  if (!req.is('multipart/form-data')) return next(new shared.AppError('VALIDATION_FAILED', 'Submit client details and an identity document using multipart/form-data.'));
  receiveDocument(req, res, error => {
    if (error) return next(new shared.AppError('VALIDATION_FAILED',
      'Upload one JPEG, PNG or PDF of 5 MB or smaller, with one client payload.',
      [{ field: 'document', issue: 'Check the file size and upload format.' }]));
    next();
  });
}

module.exports = { uploadDocument };
