// utils/email.js
//
// Handles all outgoing email for MY PADI via Gmail + Nodemailer.
// Two email types: signup verification codes, and password reset codes.
// Both share the same visual template for consistency, just different
// headline text and code purpose.

const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD,
  },
});

// ---------- Shared HTML template ----------
// Matches the app's dark navy / electric blue design system so the
// email feels like it genuinely comes from MY PADI, not a generic
// automated notice.
function buildEmailHtml({ headline, message, code, footerNote }) {
  return `
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0; padding:0; background-color:#f4f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f5f9; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 480px; background-color:#0A0E27; border-radius: 20px; overflow: hidden;" cellpadding="0" cellspacing="0">

          <!-- Header / Logo -->
          <tr>
            <td align="center" style="padding: 40px 32px 24px 32px;">
              <span style="color:#4F8EF7; font-size:22px; font-weight:800; letter-spacing:1px; font-family: Arial, sans-serif;">MY PADI</span>
            </td>
          </tr>

          <!-- Headline -->
          <tr>
            <td align="center" style="padding: 0 32px;">
              <h1 style="color:#FFFFFF; font-size:22px; font-weight:800; margin:0 0 8px 0;">${headline}</h1>
              <p style="color:#8892B0; font-size:14px; line-height:22px; margin:0 0 28px 0;">${message}</p>
            </td>
          </tr>

          <!-- Code box -->
          <tr>
            <td align="center" style="padding: 0 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" style="background-color:#141935; border: 1px solid #1E2548; border-radius: 16px; width: 100%;">
                <tr>
                  <td align="center" style="padding: 28px 16px;">
                    <span style="color:#4F8EF7; font-size:36px; font-weight:800; letter-spacing:10px; font-family: 'Courier New', monospace;">${code}</span>
                  </td>
                </tr>
              </table>
              <p style="color:#3D4266; font-size:12px; margin: 16px 0 0 0;">This code expires in 10 minutes.</p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td align="center" style="padding: 36px 32px 40px 32px;">
              <div style="height:1px; background-color:#1E2548; width:100%; margin-bottom:24px;"></div>
              <p style="color:#3D4266; font-size:12px; line-height:20px; margin:0;">
                ${footerNote}
              </p>
              <p style="color:#3D4266; font-size:12px; margin: 16px 0 0 0;">
                MY PADI — Federal University of Technology, Owerri
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

// ---------- Send a signup verification code ----------
async function sendVerificationEmail(toEmail, fullName, code) {
  const html = buildEmailHtml({
    headline: `Welcome, ${fullName.split(' ')[0]}`,
    message: 'Enter this code in the app to verify your email address and activate your MY PADI account.',
    code,
    footerNote: "If you didn't create a MY PADI account, you can safely ignore this email.",
  });

  await transporter.sendMail({
    from: `"MY PADI" <${process.env.GMAIL_USER}>`,
    to: toEmail,
    subject: 'Verify your MY PADI account',
    html,
  });
}

// ---------- Send a password reset code ----------
async function sendPasswordResetEmail(toEmail, fullName, code) {
  const html = buildEmailHtml({
    headline: 'Reset your password',
    message: `Hi ${fullName.split(' ')[0]}, enter this code in the app to set a new password for your MY PADI account.`,
    code,
    footerNote: "If you didn't request a password reset, you can safely ignore this email — your password will not be changed.",
  });

  await transporter.sendMail({
    from: `"MY PADI" <${process.env.GMAIL_USER}>`,
    to: toEmail,
    subject: 'Reset your MY PADI password',
    html,
  });
}

module.exports = { sendVerificationEmail, sendPasswordResetEmail };