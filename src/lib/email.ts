import "server-only";

import { render } from "@react-email/render";
import nodemailer, { type Transporter } from "nodemailer";
import { type ReactNode } from "react";

interface SendEmailOptions {
  to: string | string[];
  subject: string;
  /** React Email component. Will be rendered to HTML before sending. */
  react?: ReactNode;
  /** Pre-rendered HTML. Use when not using a React template. */
  html?: string;
  replyTo?: string | string[];
}

interface SendEmailResult {
  id?: string;
  error?: string;
}

let mailer: Transporter | null = null;

/**
 * SMTP transport (Amazon SES in production, same setup as wody and wapy).
 *
 * SMTP_SECURE=true uses TLS from the start (port 465); otherwise the
 * connection upgrades with STARTTLS (port 587).
 */
function getMailer(): Transporter {
  if (!mailer) {
    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_SECURE } = process.env;
    const secure = SMTP_SECURE === "true";
    mailer = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT ? Number(SMTP_PORT) : secure ? 465 : 587,
      secure,
      ...(SMTP_USER ? { auth: { user: SMTP_USER, pass: SMTP_PASS ?? "" } } : {}),
    });
  }
  return mailer;
}

/**
 * Send a transactional email over SMTP.
 *
 * Pass either `react` (a React Email component) or `html` (pre-rendered HTML).
 * `react` is rendered to HTML server-side via @react-email/render before sending.
 * Without SMTP_HOST nothing is sent and an error result is returned.
 *
 * Example:
 *   import { WelcomeEmail } from "@/emails/welcome";
 *   await sendEmail({
 *     to: "user@example.com",
 *     subject: "¡Bienvenido/a a mangui!",
 *     react: <WelcomeEmail name="Juan" />,
 *   });
 */
export async function sendEmail({
  to,
  subject,
  react,
  html,
  replyTo,
}: SendEmailOptions): Promise<SendEmailResult> {
  let resolvedHtml: string | undefined = html;

  if (react) {
    resolvedHtml = await render(react);
  }

  if (!resolvedHtml) {
    return { error: "Either `react` or `html` must be provided." };
  }

  if (!process.env.SMTP_HOST) {
    console.warn("[email] SMTP_HOST not set — skipping email");
    return { error: "SMTP_HOST not configured" };
  }

  try {
    const info = await getMailer().sendMail({
      from: process.env.EMAIL_FROM || "mangui <hola@mangui.com.ar>",
      to,
      subject,
      html: resolvedHtml,
      ...(replyTo ? { replyTo } : {}),
    });
    return { id: info.messageId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[email] SMTP error:", message);
    return { error: message };
  }
}
