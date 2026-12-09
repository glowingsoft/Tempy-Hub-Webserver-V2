const { sendEmailViaAwsSes } = require("./emailUtil");

/**
 * Single exit point for transactional mail (invites, newsletters, alerts).
 * Delivers through AWS SES when EMAIL_ENABLED=true; otherwise logs the
 * accept/preview link so local flows still work.
 */
const sendTransactionalEmail = async ({
  to,
  subject,
  html,
  previewUrl,
  attachments,
  throwOnError = false,
}) => {
  const recipients = Array.isArray(to) ? to : [to];

  if (process.env.EMAIL_ENABLED === "true") {
    const result = await sendEmailViaAwsSes(recipients, subject, html, {
      attachments,
      throwOnError,
    });
    return { delivered: Boolean(result) };
  }

  console.log(
    [
      "",
      "✉️  Email not sent (EMAIL_ENABLED is not true)",
      `   To:      ${recipients.join(", ")}`,
      `   Subject: ${subject}`,
      attachments?.length
        ? `   Attached: ${attachments.map((file) => file.name).join(", ")}`
        : null,
      previewUrl ? `   Link:    ${previewUrl}` : null,
      "",
    ]
      .filter(Boolean)
      .join("\n")
  );

  return { delivered: false };
};

module.exports = { sendTransactionalEmail };
