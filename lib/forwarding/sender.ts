import nodemailer from "nodemailer";

export class EmailDeliveryError extends Error {
  public readonly provider?: string;
  public readonly status?: number;
  public readonly code?: string;

  constructor(
    message: string,
    options?: {
      provider?: string;
      status?: number;
      code?: string;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = "EmailDeliveryError";
    this.provider = options?.provider;
    this.status = options?.status;
    this.code = options?.code;
    if (options?.cause) {
      this.cause = options.cause;
    }
  }
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendInvoiceEmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments: EmailAttachment[];
  from?: string;
}

export interface SendInvoiceEmailOptions {
  apiKey?: string;
  from?: string;
  fetchFn?: typeof fetch;
  mock?: boolean;
  sendFn?: (payload: SendInvoiceEmailPayload) => Promise<SendEmailResult>;
}

export interface SendEmailResult {
  success: boolean;
  provider: "resend" | "postmark" | "smtp" | "gmail" | "mock" | "custom";
  messageId?: string;
  to: string;
  attachmentsSent: number;
}

/**
 * Verstuurt een e-mail met factuurbijlage naar het upload-adres van de boekhouding.
 * Ondersteunt Resend REST API, Postmark REST API, Gmail / SMTP via Nodemailer, custom injecties en een veilige mock-modus.
 */
export async function sendInvoiceEmail(
  payload: SendInvoiceEmailPayload,
  options?: SendInvoiceEmailOptions
): Promise<SendEmailResult> {
  const customFetch = options?.fetchFn || fetch;
  const defaultFrom =
    process.env.EMAIL_FROM ||
    (process.env.SMTP_USER ? `KamiFlow Facturen <${process.env.SMTP_USER}>` : undefined) ||
    (process.env.GMAIL_USER ? `KamiFlow Facturen <${process.env.GMAIL_USER}>` : undefined) ||
    "KamiFlow Facturen <facturen@kamiflow.nl>";

  const fromAddress = options?.from || payload.from || defaultFrom;

  // 1. Custom verzendfunctie (handig voor tests en custom SMTP bridges)
  if (options?.sendFn) {
    return await options.sendFn(payload);
  }

  // 2. Mock mode (voor lokale tests en CI runs zonder echte mail-tokens)
  const isMock =
    options?.mock ||
    process.env.MOCK_EMAIL_SEND === "true" ||
    process.env.NODE_ENV === "test";

  const resendApiKey = options?.apiKey || process.env.RESEND_API_KEY;
  const postmarkToken = process.env.POSTMARK_SERVER_TOKEN;

  // 3. Resend REST API (primaire mailservice bij eigen domein)
  if (resendApiKey) {
    try {
      const res = await customFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [payload.to],
          subject: payload.subject,
          text: payload.text,
          html: payload.html || undefined,
          attachments: payload.attachments.map((att) => ({
            filename: att.filename,
            content: att.content.toString("base64"),
          })),
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new EmailDeliveryError(
          `Resend API fout (${res.status}): ${errText}`,
          { provider: "resend", status: res.status }
        );
      }

      const data = await res.json();
      return {
        success: true,
        provider: "resend",
        messageId: data?.id || `resend_${Date.now()}`,
        to: payload.to,
        attachmentsSent: payload.attachments.length,
      };
    } catch (err: any) {
      if (err instanceof EmailDeliveryError) throw err;
      throw new EmailDeliveryError(`Netwerkfout bij aanroepen Resend API: ${err.message}`, {
        provider: "resend",
        code: "network_error",
        cause: err,
      });
    }
  }

  // 4. Postmark REST API (secundaire service bij eigen domein)
  if (postmarkToken) {
    try {
      const res = await customFetch("https://api.postmarkapp.com/email", {
        method: "POST",
        headers: {
          "X-Postmark-Server-Token": postmarkToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          From: fromAddress,
          To: payload.to,
          Subject: payload.subject,
          TextBody: payload.text,
          HtmlBody: payload.html || undefined,
          Attachments: payload.attachments.map((att) => ({
            Name: att.filename,
            Content: att.content.toString("base64"),
            ContentType: att.contentType || "application/pdf",
          })),
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new EmailDeliveryError(
          `Postmark API fout (${res.status}): ${errText}`,
          { provider: "postmark", status: res.status }
        );
      }

      const data = await res.json();
      return {
        success: true,
        provider: "postmark",
        messageId: data?.MessageID || `postmark_${Date.now()}`,
        to: payload.to,
        attachmentsSent: payload.attachments.length,
      };
    } catch (err: any) {
      if (err instanceof EmailDeliveryError) throw err;
      throw new EmailDeliveryError(`Netwerkfout bij aanroepen Postmark API: ${err.message}`, {
        provider: "postmark",
        code: "network_error",
        cause: err,
      });
    }
  }

  // 5. Gmail SMTP / Nodemailer (totdat er een eigen domein is zoals send@kamiflow.nl)
  const smtpUser = process.env.SMTP_USER || process.env.GMAIL_USER;
  const smtpPass = process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD;
  const smtpHost =
    process.env.SMTP_HOST || (smtpUser?.includes("@gmail.com") ? "smtp.gmail.com" : undefined);
  const smtpPort = process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 587;
  const smtpSecure = process.env.SMTP_SECURE === "true" || smtpPort === 465;

  if (smtpHost && smtpUser && smtpPass) {
    try {
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });

      const info = await transporter.sendMail({
        from: fromAddress,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html || undefined,
        attachments: payload.attachments.map((att) => ({
          filename: att.filename,
          content: att.content,
          contentType: att.contentType || "application/pdf",
        })),
      });

      const isGmail = smtpHost.includes("gmail") || smtpUser.includes("@gmail.com");
      return {
        success: true,
        provider: isGmail ? "gmail" : "smtp",
        messageId: info.messageId || `smtp_${Date.now()}`,
        to: payload.to,
        attachmentsSent: payload.attachments.length,
      };
    } catch (err: any) {
      if (err instanceof EmailDeliveryError) throw err;
      throw new EmailDeliveryError(`SMTP / Gmail verzendfout: ${err.message}`, {
        provider: smtpHost.includes("gmail") ? "gmail" : "smtp",
        code: "smtp_error",
        cause: err,
      });
    }
  }

  // 6. Als mock-modus actief is
  if (isMock) {
    return {
      success: true,
      provider: "mock",
      messageId: `mock_email_${Date.now()}`,
      to: payload.to,
      attachmentsSent: payload.attachments.length,
    };
  }

  // 7. Geen werkende e-mailconfiguratie gevonden
  throw new EmailDeliveryError(
    "Geen e-mailservice geconfigureerd. Stel SMTP_USER/SMTP_PASS (Gmail), RESEND_API_KEY of POSTMARK_SERVER_TOKEN in, of activeer MOCK_EMAIL_SEND=true.",
    { code: "unconfigured" }
  );
}
