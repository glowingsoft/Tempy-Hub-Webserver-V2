const APP_NAME = "Tempy Hub";
const BRAND_WORDMARK = "TEMPYHUB";

const COLORS = {
  header: "#05070A",
  navy: "#0A3D73",
  blue: "#0B5CAB",
  sky: "#5BA4D9",
  ink: "#12263A",
  muted: "#5B6B7C",
  page: "#E8EEF5",
  card: "#FFFFFF",
  buttonText: "#FFFFFF",
};

const currentYear = () => new Date().getFullYear();

const emailAssetUrl = (fileName) => {
  const root = (
    process.env.PUBLIC_API_URL ||
    process.env.EMAIL_ASSET_BASE_URL ||
    ""
  ).replace(/\/+$/, "");
  return root ? `${root}/api/v1/email-assets/${fileName}` : "";
};

const storeHref = (envName) => {
  const value = String(process.env[envName] || "").trim();
  return value || "#";
};

const imgTag = ({ src, alt, width, height }) => {
  if (!src) return "";
  return `<img src="${src}" alt="${alt}" width="${width}" height="${height}" style="display:block;border:0;outline:none;text-decoration:none;height:${height}px;width:${width}px;" />`;
};

const emailHeader = () => {
  const logo = imgTag({
    src: emailAssetUrl("tempy-logo.png"),
    alt: BRAND_WORDMARK,
    width: 72,
    height: 72,
  });
  return `
  <tr>
    <td align="center" style="background-color:${COLORS.header};padding:28px 24px 24px;">
      ${logo}
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:22px;font-weight:700;letter-spacing:2px;color:${COLORS.sky};margin-top:${logo ? "12" : "0"}px;">
        ${BRAND_WORDMARK}
      </div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#9BB6CC;margin-top:4px;">
        ${APP_NAME}
      </div>
    </td>
  </tr>`;
};

const emailFooter = () => {
  const appStore = imgTag({
    src: emailAssetUrl("app-store.webp"),
    alt: "Download on the App Store",
    width: 120,
    height: 40,
  });
  const playStore = imgTag({
    src: emailAssetUrl("google-play.jpg"),
    alt: "Get it on Google Play",
    width: 120,
    height: 40,
  });
  const appStoreHref = storeHref("EMAIL_APP_STORE_URL");
  const playStoreHref = storeHref("EMAIL_PLAY_STORE_URL");

  return `
  <tr>
    <td align="center" style="background-color:${COLORS.navy};padding:28px 24px 24px;">
      <p style="margin:0 0 14px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#FFFFFF;">
        Get the ${APP_NAME} app on your phone
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center">
        <tr>
          <td style="padding:0 6px;">
            <a href="${appStoreHref}" target="_blank" style="text-decoration:none;color:#FFFFFF;">
              ${appStore || `<span style="display:inline-block;padding:10px 14px;border:1px solid #FFFFFF;border-radius:6px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#FFFFFF;">App Store</span>`}
            </a>
          </td>
          <td style="padding:0 6px;">
            <a href="${playStoreHref}" target="_blank" style="text-decoration:none;color:#FFFFFF;">
              ${playStore || `<span style="display:inline-block;padding:10px 14px;border:1px solid #FFFFFF;border-radius:6px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#FFFFFF;">Google Play</span>`}
            </a>
          </td>
        </tr>
      </table>
      <p style="margin:18px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#C5D6E6;">
        &copy; ${currentYear()} ${APP_NAME}. All rights reserved.
      </p>
    </td>
  </tr>`;
};

const ctaButton = ({ href, label }) => `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:8px auto 16px;">
    <tr>
      <td align="center" bgcolor="${COLORS.blue}" style="background-color:${COLORS.blue};border-radius:8px;">
        <a href="${href}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:${COLORS.buttonText};text-decoration:none;">
          ${label}
        </a>
      </td>
    </tr>
  </table>`;

const brandedEmail = ({ heading, bodyHtml, preheader = "" }) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${heading || APP_NAME}</title>
  </head>
  <body style="margin:0;padding:0;background-color:${COLORS.page};">
    ${preheader ? `<div style="display:none;max-height:0;overflow:hidden;">${preheader}</div>` : ""}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${COLORS.page};padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background-color:${COLORS.card};border-radius:12px;overflow:hidden;">
            ${emailHeader()}
            <tr>
              <td style="padding:32px 28px 8px;font-family:Arial,Helvetica,sans-serif;color:${COLORS.ink};">
                ${heading ? `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.35;color:${COLORS.navy};">${heading}</h1>` : ""}
                <div style="font-size:16px;line-height:1.6;color:${COLORS.ink};">
                  ${bodyHtml}
                </div>
              </td>
            </tr>
            ${emailFooter()}
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

module.exports = {
  APP_NAME,
  COLORS,
  brandedEmail,
  ctaButton,
  emailAssetUrl,
};
