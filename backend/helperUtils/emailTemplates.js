const {
  APP_NAME,
  COLORS,
  brandedEmail,
  ctaButton,
} = require("./emailLayout");

const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char])
  );

const labelRole = (role) =>
  String(role || "staff")
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (char) => char.toUpperCase())
    .trim();

const atPlace = (organizationName, branchName) => {
  const org = escapeHtml(organizationName);
  const branch = branchName ? ` at <strong>${escapeHtml(branchName)}</strong>` : "";
  return `<strong>${org}</strong>${branch}`;
};

const paragraph = (html) =>
  `<p style="margin:0 0 14px;">${html}</p>`;

const otpBlock = (otp) =>
  `<p style="margin:16px 0;text-align:center;font-size:28px;letter-spacing:0.18em;font-weight:bold;color:${COLORS.blue};">${escapeHtml(otp)}</p>`;

const muted = (html) =>
  `<p style="margin:16px 0 0;font-size:14px;color:${COLORS.muted};">${html}</p>`;

const registrationOtpEmailTemplate = (otp) =>
  brandedEmail({
    heading: `Welcome to ${APP_NAME}`,
    preheader: `Your ${APP_NAME} registration code`,
    bodyHtml: `${paragraph("Hello,")}
      ${paragraph("Thank you for registering with us. Please use the code below to complete your registration:")}
      ${otpBlock(otp)}
      ${muted("If you didn't initiate this request, you can ignore this email.")}`,
  });

const forgotPasswordOtpEmailTemplate = (otp) =>
  brandedEmail({
    heading: "Password reset request",
    preheader: `Your ${APP_NAME} password reset code`,
    bodyHtml: `${paragraph("Hello,")}
      ${paragraph(`We received a request to reset your password for your ${APP_NAME} account. Use the code below:`)}
      ${otpBlock(otp)}
      ${muted("If you didn't request this, you can ignore this email. Your password will remain unchanged.")}`,
  });

const kioskCheckInOtpEmailTemplate = (otp) =>
  brandedEmail({
    heading: "Kiosk check-in code",
    preheader: `Your ${APP_NAME} kiosk check-in code`,
    bodyHtml: `${paragraph("Hello,")}
      ${paragraph(`We received a request to check in at a ${APP_NAME} kiosk. Use the code below to complete your check-in:`)}
      ${otpBlock(otp)}
      ${paragraph("This code expires in 10 minutes.")}
      ${muted("If you didn't request this check-in, you can ignore this email.")}`,
  });

const stripeEmailTemplate = ({ name, link }) =>
  brandedEmail({
    heading: "Complete your Stripe account",
    preheader: "Verify your details to get paid on time",
    bodyHtml: `${paragraph(`Hey ${escapeHtml(name)},`)}
      ${paragraph("You’re almost ready to start a whole new Tempy Hub experience.")}
      ${paragraph("Click the button below to verify the details you provided, so you can be paid on time.")}
      ${paragraph("Have a copy of your <strong>ID and a proof of address</strong> ready. This helps keep your money safe and meet regulations.")}
      <p style="margin:0 0 8px;"><strong>Accepted IDs:</strong></p>
      <ul style="margin:0 0 14px;padding-left:20px;">
        <li>Valid passport (all four corners must be showing)</li>
        <li>Valid photocard driving licence (not provisional, and only if not used for proof of address)</li>
        <li>Valid government-issued national identity card with a photograph (electronic copy, both sides)</li>
      </ul>
      ${paragraph("We can accept a clear scan or a photo of your document.")}
      <p style="margin:0 0 8px;">Acceptable proof of business or individual address:</p>
      <ul style="margin:0 0 16px;padding-left:20px;">
        <li>Gas, electricity or landline telephone bill (maximum 90 days old; may be printed online)</li>
        <li>Council tax or water bill (must relate to the current charging period)</li>
      </ul>
      ${paragraph("A PDF download or screenshot is fine if your accounts are online.")}
      ${ctaButton({ href: escapeHtml(link), label: "Verify your account" })}
      ${paragraph("We wish you a Tempy Hub experience.")}
      ${paragraph("Best regards,<br />Tempy Hub Team")}`,
  });

const invitationEmailTemplate = ({
  headline,
  inviteeName,
  bodyHtml,
  acceptUrl,
  ctaLabel = "Accept invitation",
  code,
  expiresInDays,
}) =>
  brandedEmail({
    heading: escapeHtml(headline),
    preheader: headline,
    bodyHtml: `${paragraph(`Hello${inviteeName ? ` ${escapeHtml(inviteeName)}` : ""},`)}
      ${bodyHtml}
      ${
        acceptUrl
          ? `${ctaButton({ href: escapeHtml(acceptUrl), label: escapeHtml(ctaLabel) })}
      ${muted(`Or paste this link into your browser:<br />${escapeHtml(acceptUrl)}`)}`
          : ""
      }
      ${code ? otpBlock(code) : ""}
      ${expiresInDays ? paragraph(`This invitation expires in ${escapeHtml(expiresInDays)} days.`) : ""}
      ${muted("If you were not expecting this, you can ignore this email.")}`,
  });

const staffInvitationEmailTemplate = ({
  inviteeName,
  organizationName,
  branchName,
  roleLabel,
  acceptUrl,
  expiresInDays,
}) => {
  const isOwner = String(roleLabel) === "owner";
  const place = atPlace(organizationName, isOwner ? "" : branchName);
  if (isOwner) {
    return invitationEmailTemplate({
      headline: `Activate your ${APP_NAME} organisation`,
      inviteeName,
      bodyHtml: `${paragraph(`You have been invited to activate ${place} as the owner.`)}
        ${paragraph("Set your password to accept this invitation and finish activating the organisation:")}`,
      acceptUrl,
      expiresInDays,
    });
  }
  return invitationEmailTemplate({
    headline: `You have been invited to ${APP_NAME}`,
    inviteeName,
    bodyHtml: `${paragraph(`You have been invited to join ${place} as <strong>${escapeHtml(labelRole(roleLabel))}</strong>.`)}
        ${paragraph("Set your password to activate your account:")}`,
    acceptUrl,
    expiresInDays,
  });
};

const familyDataReadyEmailTemplate = ({ name, appUrl, expiresAt }) => {
  const until = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/London",
  }).format(expiresAt);
  return brandedEmail({
    heading: "Your data is ready",
    preheader: `Your ${APP_NAME} data export is ready to download`,
    bodyHtml: `${paragraph(`Hello${name ? ` ${escapeHtml(name)}` : ""},`)}
      ${paragraph("The copy of your data that you asked for is ready.")}
      ${ctaButton({ href: escapeHtml(appUrl), label: `Open ${APP_NAME}` })}
      ${paragraph(`It is available until ${until} and only from your account.`)}
      ${muted("If you did not ask for this, change your password and tell the home.")}`,
  });
};

const familyInvitationEmailTemplate = ({
  inviteeName,
  residentName,
  organizationName,
  branchName,
  acceptUrl,
  expiresInDays,
}) =>
  invitationEmailTemplate({
    headline: `Join ${APP_NAME} as family`,
    inviteeName,
    bodyHtml: `${paragraph(`${atPlace(organizationName, branchName)} has invited you to stay connected with <strong>${escapeHtml(residentName)}</strong>.`)}
          ${paragraph("Set your password to activate your family account:")}`,
    acceptUrl,
    expiresInDays,
  });

const visitorAccountInvitationEmailTemplate = ({
  name,
  organizationName,
  branchName,
  personType,
  acceptUrl,
  expiresInDays,
}) => {
  const appLabel =
    personType === "resident"
      ? "the resident app"
      : "the visitor and contractor app";
  return invitationEmailTemplate({
    headline: `Your ${APP_NAME} ${personType || "visitor"} account`,
    inviteeName: name,
    bodyHtml: `${paragraph(`${atPlace(organizationName, branchName)} invited you to sign in to ${appLabel}.`)}
          ${paragraph("Set your password to activate your account:")}`,
    acceptUrl,
    expiresInDays,
  });
};

const staffKioskPinEmailTemplate = ({
  staffName,
  organizationName,
  branchName,
  pin,
}) =>
  invitationEmailTemplate({
    headline: `${APP_NAME} kiosk PIN`,
    inviteeName: staffName,
    bodyHtml: `${paragraph(`Your kiosk PIN for ${atPlace(organizationName, branchName)} has been set.`)}
          ${paragraph("Use this PIN at the reception kiosk to clock in and out:")}`,
    code: pin,
  });

const siteEmergencyPinEmailTemplate = ({
  managerName,
  organizationName,
  branchName,
  pin,
}) =>
  invitationEmailTemplate({
    headline: `${APP_NAME} emergency PIN updated`,
    inviteeName: managerName,
    bodyHtml: `${paragraph(`The emergency PIN for ${atPlace(organizationName, branchName)} has been updated.`)}
          ${paragraph("Use this PIN at the kiosk if you need to start an emergency evacuation:")}`,
    code: pin,
  });

const siteActivationCodeEmailTemplate = ({
  managerName,
  organizationName,
  branchName,
  code,
  ttlHours,
}) =>
  invitationEmailTemplate({
    headline: `${APP_NAME} kiosk activation code`,
    inviteeName: managerName,
    bodyHtml: `${paragraph(`A new kiosk activation code was issued for ${atPlace(organizationName, branchName)}.`)}
          ${paragraph("Enter this code on the kiosk to activate it:")}
          ${ttlHours ? paragraph(`This code expires in ${escapeHtml(ttlHours)} hours.`) : ""}`,
    code,
  });

const visitorInvitationEmailTemplate = ({
  visitorName,
  organizationName,
  branchName,
  inviteCode,
}) =>
  invitationEmailTemplate({
    headline: `Your ${APP_NAME} visit code`,
    inviteeName: visitorName,
    bodyHtml: `${paragraph(`You have been invited to visit ${atPlace(organizationName, branchName)}.`)}
          ${paragraph("Enter this code on the reception kiosk:")}`,
    code: inviteCode,
  });

module.exports = {
  registrationOtpEmailTemplate,
  forgotPasswordOtpEmailTemplate,
  kioskCheckInOtpEmailTemplate,
  stripeEmailTemplate,
  staffInvitationEmailTemplate,
  familyInvitationEmailTemplate,
  familyDataReadyEmailTemplate,
  visitorInvitationEmailTemplate,
  visitorAccountInvitationEmailTemplate,
  siteEmergencyPinEmailTemplate,
  staffKioskPinEmailTemplate,
  siteActivationCodeEmailTemplate,
};
