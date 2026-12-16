/**
 * Server-only Resend transactional email client.
 * Sends EarnyBee emails from your verified domain (e.g. no-reply@earnybee.com)
 * with zero supabase.co links so emails land cleanly in the primary inbox.
 */

const RESEND_API_ENDPOINT = "https://api.resend.com/emails";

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

export async function sendVerificationCodeEmail(
  input: SendVerificationCodeEmailInput
): Promise<{ id: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured.");
  }

  const from = getResendFromEmail();
  const safeName = input.firstName?.trim()
    ? escapeHtml(input.firstName.trim())
    : null;
  const greeting = safeName ? `Hi ${safeName},` : "Hi there,";
  const plainGreeting = input.firstName?.trim()
    ? `Hi ${input.firstName.trim()},`
    : "Hi there,";
  const expiresMinutes = input.expiresInMinutes ?? 10;
  const spacedCode = input.code.split("").join(" ");

  const subject = `${input.code} is your EarnyBee verification code`;

  const text = [
    plainGreeting,
    "",
    `Your EarnyBee verification code is: ${input.code}`,
    "",
    `Enter this 4-digit code on EarnyBee to confirm your email and unlock your 100 free monthly credits. This code expires in ${expiresMinutes} minutes.`,
    "",
    "If you did not create an EarnyBee account, you can safely ignore this email.",
    "",
    "— EarnyBee Studio (earnybee.com)",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Verify your EarnyBee email</title>
  </head>
  <body style="margin:0;padding:0;background-color:#05060A;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#E2E8F0;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#05060A;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;background-color:#0B0E17;border:1px solid #1E2436;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="padding:28px 28px 16px 28px;text-align:center;">
                <img src="https://www.earnybee.com/icon-192.png" alt="EarnyBee" width="44" height="44" style="display:inline-block;border-radius:10px;border:1px solid #262C40;" />
                <div style="margin-top:12px;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#FFFFFF;">
                  Earny<span style="color:#FACC15;">Bee</span>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:8px 28px 28px 28px;">
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.5;color:#E2E8F0;">
                  ${greeting}
                </p>
                <p style="margin:0 0 22px 0;font-size:14px;line-height:1.6;color:#94A3B8;">
                  Enter this 4-digit code to verify your email address and unlock your <strong>100 free monthly credits</strong>:
                </p>
                <div style="background-color:#111626;border:1px solid #2B3350;border-radius:12px;padding:20px 16px;text-align:center;margin:0 0 22px 0;">
                  <span style="font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:36px;font-weight:700;letter-spacing:0.28em;color:#FFFFFF;padding-left:0.28em;">
                    ${escapeHtml(spacedCode)}
                  </span>
                </div>
                <p style="margin:0 0 8px 0;font-size:13px;line-height:1.5;color:#94A3B8;">
                  This code expires in <strong>${expiresMinutes} minutes</strong> and can only be used once.
                </p>
                <p style="margin:0;font-size:12px;line-height:1.5;color:#64748B;">
                  If you didn't request this code, you can safely ignore this email.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 28px;border-top:1px solid #1E2436;text-align:center;font-size:12px;color:#64748B;">
                EarnyBee Studio · AI Vertical Video Studio
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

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
