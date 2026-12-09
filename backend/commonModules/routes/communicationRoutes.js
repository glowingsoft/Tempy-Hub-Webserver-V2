// communicationRoutes.js
const express = require('express');
const auth = require('@middlewares/authMiddleware');
const {
  sendEmailAws,
  testSendEmailSes,
  sendNotificationControllerForTesting,
} = require('../controllers/communicationController');

const router = express.Router();

router.post('/send-email-aws', auth, sendEmailAws);
router.post('/test-ses', auth, testSendEmailSes);

router.post('/send-notification', auth, sendNotificationControllerForTesting);

module.exports = router;
