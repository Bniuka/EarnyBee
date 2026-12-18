/**
 * Server-only Resend transactional email client.
 * Sends EarnyBee emails from your verified domain (e.g. no-reply@earnybee.com)
 * with an animated live hero banner hosted on www.earnybee.com, multi-stop
 * luminous gradients, 4 glowing digit tiles, and zero supabase.co links.
 */

const RESEND_API_ENDPOINT = "https://api.resend.com/emails";
const HERO_GIF_URL = "https://www.earnybee.com/email/earnybee-verify-hero.gif";
const ICON_URL = "https://www.earnybee.com/icon-192.png";

export function isResendConfigured(): boolean {
  const key = process.env.RESEND_API_KEY?.trim();
  return Boolean(key && !key.startsWith("re_your_") && key.length >= 10);
}

export function getResendFromEmail(): string {
  return (
    process.env.RESEND_FROM_EMAIL?.trim() || "EarnyBee <no-reply@earnybee.com>"
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface SendVerificationCodeEmailInput {
  to: string;
  code: string;
  firstName?: string | null;
  expiresInMinutes?: number;
}

export function buildVerificationCodeEmailContent(
  input: SendVerificationCodeEmailInput
): { subject: string; html: string; text: string } {
  const safeName = input.firstName?.trim()
    ? escapeHtml(input.firstName.trim())
    : null;
  const greeting = safeName ? `Hi ${safeName},` : "Hi creator,";
  const plainGreeting = input.firstName?.trim()
    ? `Hi ${input.firstName.trim()},`
    : "Hi creator,";
  const expiresMinutes = input.expiresInMinutes ?? 10;
  const digits = input.code.trim().slice(0, 4).padEnd(4, "•").split("");

  const subject = `${input.code} is your EarnyBee verification code`;

  const text = [
    plainGreeting,
    "",
    `Your EarnyBee 4-digit verification code is: ${input.code}`,
    "",
    `Enter this code on EarnyBee to confirm your email and unlock your 400 free monthly credits. This code expires in ${expiresMinutes} minutes and can only be used once.`,
    "",
    "What unlocks instantly:",
    "- 400 Free Credits (monthly reset)",
    "- AI Viral Cuts (9:16 face-tracked vertical shorts)",
    "- Kinetic Word-by-Word Captions",
    "",
    "If you did not create an EarnyBee account, you can safely ignore this email.",
    "",
    "— EarnyBee Studio (https://www.earnybee.com)",
  ].join("\n");

  const tileGradients = [
    "linear-gradient(155deg,#8B5CF6 0%,#38BDF8 100%)",
    "linear-gradient(155deg,#6366F1 0%,#22D3EE 100%)",
    "linear-gradient(155deg,#22D3EE 0%,#A855F7 100%)",
    "linear-gradient(155deg,#A855F7 0%,#FACC15 100%)",
  ];

  const digitCellsHtml = digits
    .map(
      (d, idx) => `
      <td align="center" style="padding:0 5px;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td class="eb-digit-rim" style="background:${tileGradients[idx % tileGradients.length]};border-radius:14px;padding:1.5px;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" valign="middle" width="66" height="74" style="width:66px;height:74px;background-color:#0D1226;background-image:radial-gradient(circle at 50% 0%,rgba(139,92,246,0.28),rgba(13,18,38,0.96) 72%);border-radius:12.5px;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:36px;font-weight:800;line-height:1;color:#FFFFFF;text-shadow:0 0 18px rgba(139,92,246,0.55);">
                    ${escapeHtml(d)}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>`
    )
    .join("");

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>Verify your EarnyBee email</title>
    <style>
      :root { color-scheme: dark; supported-color-schemes: dark; }
      @keyframes ebBorderPulse {
        0%, 100% { filter: brightness(1); }
        50% { filter: brightness(1.22); }
      }
      @keyframes ebVaultGlow {
        0%, 100% { box-shadow: 0 0 24px rgba(139, 92, 246, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.08); }
        50% { box-shadow: 0 0 38px rgba(34, 211, 238, 0.34), inset 0 1px 0 rgba(250, 204, 21, 0.22); }
      }
      .eb-outer-frame { animation: ebBorderPulse 5s ease-in-out infinite; }
      .eb-vault-card { animation: ebVaultGlow 4s ease-in-out infinite; }
      @media only screen and (max-width: 520px) {
        .eb-pad { padding-left: 18px !important; padding-right: 18px !important; }
        .eb-h1 { font-size: 22px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#04050A;background-image:radial-gradient(circle at 50% 0%,#140B2D 0%,#04050A 62%);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#E2E8F0;-webkit-font-smoothing:antialiased;">
    <!-- Hidden inbox preview text -->
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
      ${escapeHtml(input.code)} is your EarnyBee code — enter it to unlock 400 free monthly AI video credits.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
    </div>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#04050A;background-image:radial-gradient(circle at 50% 0%,#150C31 0%,#04050A 58%);padding:28px 12px 40px 12px;">
      <tr>
        <td align="center">
          <!-- Outer luminous gradient frame -->
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="eb-outer-frame" style="max-width:560px;background-color:#7C3AED;background-image:linear-gradient(135deg,#8B5CF6 0%,#22D3EE 48%,#FACC15 100%);border-radius:22px;padding:1.5px;box-shadow:0 24px 70px rgba(0,0,0,0.75),0 0 44px rgba(124,58,237,0.24);">
            <tr>
              <td style="background-color:#090C18;border-radius:20.5px;overflow:hidden;">

                <!-- Animated Cinematic Live Hero Banner -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td style="padding:0;line-height:0;background-color:#090C18;">
                      <img src="${HERO_GIF_URL}" alt="EarnyBee — AI Long-to-Short Vertical Video Studio" width="557" style="display:block;width:100%;max-width:557px;height:auto;border:0;border-top-left-radius:20px;border-top-right-radius:20px;" />
                    </td>
                  </tr>
                </table>

                <!-- Main Body -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td class="eb-pad" style="padding:18px 32px 10px 32px;">
                      <!-- Eyebrow Pill -->
                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px 0;">
                        <tr>
                          <td style="background-color:#13172E;background-image:linear-gradient(90deg,rgba(139,92,246,0.22),rgba(34,211,238,0.16));border:1px solid rgba(139,92,246,0.42);border-radius:999px;padding:5px 12px;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#67E8F9;">
                            &#10022; STUDIO VERIFICATION CODE
                          </td>
                        </tr>
                      </table>

                      <h1 class="eb-h1" style="margin:0 0 10px 0;font-size:26px;font-weight:800;line-height:1.2;letter-spacing:-0.025em;color:#FFFFFF;">
                        Welcome to <span style="color:#FACC15;">EarnyBee</span>
                      </h1>

                      <p style="margin:0 0 8px 0;font-size:15px;line-height:1.55;color:#E2E8F0;font-weight:500;">
                        ${greeting}
                      </p>
                      <p style="margin:0 0 24px 0;font-size:14px;line-height:1.65;color:#94A3B8;">
                        Enter this 4-digit security code on EarnyBee to confirm your email and unlock your <strong style="color:#FDE047;">400 free monthly credits</strong> instantly.
                      </p>
                    </td>
                  </tr>

                  <!-- Glowing 4-Digit Vault Panel -->
                  <tr>
                    <td class="eb-pad" style="padding:0 32px 24px 32px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="eb-vault-card" style="background-color:#0D1122;background-image:linear-gradient(180deg,rgba(139,92,246,0.14) 0%,rgba(13,17,34,0.95) 55%,rgba(34,211,238,0.08) 100%);border:1px solid rgba(148,163,184,0.18);border-radius:18px;">
                        <tr>
                          <td align="center" style="padding:24px 14px 20px 14px;">
                            <div style="font-size:11px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:#94A3B8;margin:0 0 16px 0;">
                              YOUR 4-DIGIT ACCESS CODE
                            </div>

                            <!-- 4 Individual Glowing Neon Digit Tiles -->
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                              <tr>
                                ${digitCellsHtml}
                              </tr>
                            </table>

                            <!-- Expiry & Quick-Copy Plain Text Code -->
                            <div style="margin-top:18px;font-size:12px;color:#94A3B8;">
                              Expires in <strong style="color:#E2E8F0;">${expiresMinutes} minutes</strong> &middot; One-time use
                            </div>
                            <div style="margin-top:6px;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;color:#64748B;">
                              Quick copy: <span style="color:#CBD5E1;font-weight:700;">${escapeHtml(input.code)}</span>
                            </div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Luminous Gradient Divider -->
                  <tr>
                    <td class="eb-pad" style="padding:0 32px 20px 32px;">
                      <div style="height:1px;background-color:#1E243B;background-image:linear-gradient(90deg,rgba(139,92,246,0) 0%,rgba(139,92,246,0.55) 30%,rgba(34,211,238,0.55) 70%,rgba(250,204,21,0) 100%);"></div>
                    </td>
                  </tr>

                  <!-- 3-Column "What Unlocks Instantly" Strip -->
                  <tr>
                    <td class="eb-pad" style="padding:0 32px 26px 32px;">
                      <div style="font-size:11px;font-weight:700;letter-spacing:0.15em;text-transform:uppercase;color:#64748B;margin:0 0 12px 0;">
                        UNLOCKS INSTANTLY AFTER VERIFICATION
                      </div>
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td width="32%" valign="top" style="background-color:#0E1326;border:1px solid rgba(250,204,21,0.22);border-radius:12px;padding:12px 10px;text-align:center;">
                            <div style="font-size:14px;font-weight:800;color:#FACC15;">400 Credits</div>
                            <div style="margin-top:3px;font-size:11px;line-height:1.35;color:#94A3B8;">Free every month</div>
                          </td>
                          <td width="2%">&nbsp;</td>
                          <td width="32%" valign="top" style="background-color:#0E1326;border:1px solid rgba(139,92,246,0.28);border-radius:12px;padding:12px 10px;text-align:center;">
                            <div style="font-size:14px;font-weight:800;color:#C4B5FD;">AI Viral Cuts</div>
                            <div style="margin-top:3px;font-size:11px;line-height:1.35;color:#94A3B8;">9:16 face-tracked</div>
                          </td>
                          <td width="2%">&nbsp;</td>
                          <td width="32%" valign="top" style="background-color:#0E1326;border:1px solid rgba(34,211,238,0.25);border-radius:12px;padding:12px 10px;text-align:center;">
                            <div style="font-size:14px;font-weight:800;color:#67E8F9;">Live Captions</div>
                            <div style="margin-top:3px;font-size:11px;line-height:1.35;color:#94A3B8;">Word-by-word sync</div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Security Notice + Footer -->
                  <tr>
                    <td class="eb-pad" style="padding:18px 32px 24px 32px;background-color:#060811;border-top:1px solid #161C31;">
                      <p style="margin:0 0 14px 0;font-size:12px;line-height:1.55;color:#64748B;">
                        If you didn&rsquo;t create an EarnyBee account, you can safely ignore this email &mdash; no action is required.
                      </p>
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td valign="middle" style="font-size:12px;color:#94A3B8;">
                            <img src="${ICON_URL}" alt="EarnyBee" width="18" height="18" style="display:inline-block;vertical-align:middle;border-radius:4px;margin-right:7px;" />
                            <strong style="color:#E2E8F0;vertical-align:middle;">EarnyBee Studio</strong>
                          </td>
                          <td align="right" valign="middle" style="font-size:11px;color:#64748B;">
                            www.earnybee.com
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>

              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

export async function sendVerificationCodeEmail(
  input: SendVerificationCodeEmailInput
): Promise<{ id: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured.");
  }

  const from = getResendFromEmail();
  const { subject, html, text } = buildVerificationCodeEmailContent(input);

  const response = await fetch(RESEND_API_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject,
      html,
      text,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    let detail = errText;
    try {
      const parsed = JSON.parse(errText) as { message?: string };
      if (parsed.message) detail = parsed.message;
    } catch {
      // keep raw text
    }
    throw new Error(
      `Resend email failed (${response.status}): ${detail || "Unknown error"}`
    );
  }

  const data = (await response.json()) as { id?: string };
  return { id: data.id ?? "sent" };
}

export interface SendPasswordResetCodeEmailInput {
  to: string;
  code: string;
  firstName?: string | null;
  expiresInMinutes?: number;
}

export function buildPasswordResetEmailContent(
  input: SendPasswordResetCodeEmailInput
): { subject: string; html: string; text: string } {
  const safeName = input.firstName?.trim()
    ? escapeHtml(input.firstName.trim())
    : null;
  const greeting = safeName ? `Hi ${safeName},` : "Hi creator,";
  const plainGreeting = input.firstName?.trim()
    ? `Hi ${input.firstName.trim()},`
    : "Hi creator,";
  const expiresMinutes = input.expiresInMinutes ?? 10;
  const digits = input.code.trim().slice(0, 4).padEnd(4, "•").split("");

  const subject = `${input.code} is your EarnyBee password reset code`;

  const text = [
    plainGreeting,
    "",
    `Your EarnyBee 4-digit password reset code is: ${input.code}`,
    "",
    `Enter this code on EarnyBee to create a new password. This code expires in ${expiresMinutes} minutes and can only be used once.`,
    "",
    "If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.",
    "",
    "— EarnyBee Studio (https://www.earnybee.com)",
  ].join("\n");

  const tileGradients = [
    "linear-gradient(155deg,#8B5CF6 0%,#38BDF8 100%)",
    "linear-gradient(155deg,#6366F1 0%,#22D3EE 100%)",
    "linear-gradient(155deg,#22D3EE 0%,#A855F7 100%)",
    "linear-gradient(155deg,#A855F7 0%,#FACC15 100%)",
  ];

  const digitCellsHtml = digits
    .map(
      (d, idx) => `
      <td align="center" style="padding:0 5px;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td class="eb-digit-rim" style="background:${tileGradients[idx % tileGradients.length]};border-radius:14px;padding:1.5px;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" valign="middle" width="66" height="74" style="width:66px;height:74px;background-color:#0D1226;background-image:radial-gradient(circle at 50% 0%,rgba(139,92,246,0.28),rgba(13,18,38,0.96) 72%);border-radius:12.5px;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:36px;font-weight:800;line-height:1;color:#FFFFFF;text-shadow:0 0 18px rgba(139,92,246,0.55);">
                    ${escapeHtml(d)}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>`
    )
    .join("");

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>Reset your EarnyBee password</title>
    <style>
      :root { color-scheme: dark; supported-color-schemes: dark; }
      @keyframes ebBorderPulse {
        0%, 100% { filter: brightness(1); }
        50% { filter: brightness(1.22); }
      }
      @keyframes ebVaultGlow {
        0%, 100% { box-shadow: 0 0 24px rgba(139, 92, 246, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.08); }
        50% { box-shadow: 0 0 38px rgba(34, 211, 238, 0.34), inset 0 1px 0 rgba(250, 204, 21, 0.22); }
      }
      .eb-outer-frame { animation: ebBorderPulse 5s ease-in-out infinite; }
      .eb-vault-card { animation: ebVaultGlow 4s ease-in-out infinite; }
      @media only screen and (max-width: 520px) {
        .eb-pad { padding-left: 18px !important; padding-right: 18px !important; }
        .eb-h1 { font-size: 22px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#04050A;background-image:radial-gradient(circle at 50% 0%,#140B2D 0%,#04050A 62%);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#E2E8F0;-webkit-font-smoothing:antialiased;">
    <!-- Hidden inbox preview text -->
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
      ${escapeHtml(input.code)} is your EarnyBee password reset code — expires in ${expiresMinutes} minutes.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
    </div>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#04050A;background-image:radial-gradient(circle at 50% 0%,#150C31 0%,#04050A 58%);padding:28px 12px 40px 12px;">
      <tr>
        <td align="center">
          <!-- Outer luminous gradient frame -->
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="eb-outer-frame" style="max-width:560px;background-color:#7C3AED;background-image:linear-gradient(135deg,#8B5CF6 0%,#22D3EE 48%,#FACC15 100%);border-radius:22px;padding:1.5px;box-shadow:0 24px 70px rgba(0,0,0,0.75),0 0 44px rgba(124,58,237,0.24);">
            <tr>
              <td style="background-color:#090C18;border-radius:20.5px;overflow:hidden;">

                <!-- Animated Cinematic Live Hero Banner -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td style="padding:0;line-height:0;background-color:#090C18;">
                      <img src="${HERO_GIF_URL}" alt="EarnyBee — AI Long-to-Short Vertical Video Studio" width="557" style="display:block;width:100%;max-width:557px;height:auto;border:0;border-top-left-radius:20px;border-top-right-radius:20px;" />
                    </td>
                  </tr>
                </table>

                <!-- Main Body -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td class="eb-pad" style="padding:18px 32px 10px 32px;">
                      <!-- Eyebrow Pill -->
                      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px 0;">
                        <tr>
                          <td style="background-color:#13172E;background-image:linear-gradient(90deg,rgba(139,92,246,0.22),rgba(34,211,238,0.16));border:1px solid rgba(139,92,246,0.42);border-radius:999px;padding:5px 12px;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#67E8F9;">
                            &#10022; PASSWORD RESET CODE
                          </td>
                        </tr>
                      </table>

                      <h1 class="eb-h1" style="margin:0 0 10px 0;font-size:26px;font-weight:800;line-height:1.2;letter-spacing:-0.025em;color:#FFFFFF;">
                        Reset your <span style="color:#FACC15;">EarnyBee</span> password
                      </h1>

                      <p style="margin:0 0 8px 0;font-size:15px;line-height:1.55;color:#E2E8F0;font-weight:500;">
                        ${greeting}
                      </p>
                      <p style="margin:0 0 24px 0;font-size:14px;line-height:1.65;color:#94A3B8;">
                        Enter this 4-digit security code on EarnyBee to confirm it&rsquo;s you and choose a <strong style="color:#FDE047;">new password</strong> for your account.
                      </p>
                    </td>
                  </tr>

                  <!-- Glowing 4-Digit Vault Panel -->
                  <tr>
                    <td class="eb-pad" style="padding:0 32px 24px 32px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="eb-vault-card" style="background-color:#0D1122;background-image:linear-gradient(180deg,rgba(139,92,246,0.14) 0%,rgba(13,17,34,0.95) 55%,rgba(34,211,238,0.08) 100%);border:1px solid rgba(148,163,184,0.18);border-radius:18px;">
                        <tr>
                          <td align="center" style="padding:24px 14px 20px 14px;">
                            <div style="font-size:11px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:#94A3B8;margin:0 0 16px 0;">
                              YOUR 4-DIGIT RESET CODE
                            </div>

                            <!-- 4 Individual Glowing Neon Digit Tiles -->
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                              <tr>
                                ${digitCellsHtml}
                              </tr>
                            </table>

                            <!-- Expiry & Quick-Copy Plain Text Code -->
                            <div style="margin-top:18px;font-size:12px;color:#94A3B8;">
                              Expires in <strong style="color:#E2E8F0;">${expiresMinutes} minutes</strong> &middot; One-time use
                            </div>
                            <div style="margin-top:6px;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;color:#64748B;">
                              Quick copy: <span style="color:#CBD5E1;font-weight:700;">${escapeHtml(input.code)}</span>
                            </div>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Security Notice + Footer -->
                  <tr>
                    <td class="eb-pad" style="padding:18px 32px 24px 32px;background-color:#060811;border-top:1px solid #161C31;">
                      <p style="margin:0 0 14px 0;font-size:12px;line-height:1.55;color:#64748B;">
                        If you didn&rsquo;t request a password reset, you can safely ignore this email &mdash; your password will stay unchanged.
                      </p>
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td valign="middle" style="font-size:12px;color:#94A3B8;">
                            <img src="${ICON_URL}" alt="EarnyBee" width="18" height="18" style="display:inline-block;vertical-align:middle;border-radius:4px;margin-right:7px;" />
                            <strong style="color:#E2E8F0;vertical-align:middle;">EarnyBee Studio</strong>
                          </td>
                          <td align="right" valign="middle" style="font-size:11px;color:#64748B;">
                            www.earnybee.com
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>

              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

export async function sendPasswordResetCodeEmail(
  input: SendPasswordResetCodeEmailInput
): Promise<{ id: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured.");
  }

  const from = getResendFromEmail();
  const { subject, html, text } = buildPasswordResetEmailContent(input);

  const response = await fetch(RESEND_API_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject,
      html,
      text,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    let detail = errText;
    try {
      const parsed = JSON.parse(errText) as { message?: string };
      if (parsed.message) detail = parsed.message;
    } catch {
      // keep raw text
    }
    throw new Error(
      `Resend email failed (${response.status}): ${detail || "Unknown error"}`
    );
  }

  const data = (await response.json()) as { id?: string };
  return { id: data.id ?? "sent" };
}
