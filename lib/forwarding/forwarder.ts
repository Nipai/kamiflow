import { SupabaseClient } from "@supabase/supabase-js";
import {
  Database,
  EmailConnectionRow,
  EmailRow,
  ProfileRow,
} from "@/lib/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveInvoicePdf, ResolvedPdf } from "./pdf";
import {
  sendInvoiceEmail,
  SendEmailResult,
  SendInvoiceEmailOptions,
  EmailDeliveryError,
} from "./sender";

export class InvoiceForwardError extends Error {
  public readonly emailId?: string;
  public readonly code?: string;
  public readonly status?: number;

  constructor(
    message: string,
    options?: {
      emailId?: string;
      code?: string;
      status?: number;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = "InvoiceForwardError";
    this.emailId = options?.emailId;
    this.code = options?.code;
    this.status = options?.status;
    if (options?.cause) {
      this.cause = options.cause;
    }
  }
}

export interface ForwardInvoiceOptions {
  supabase?: SupabaseClient<Database>;
  fetchFn?: typeof fetch;
  forceGeneratedPdf?: boolean;
  senderOptions?: SendInvoiceEmailOptions;
  dryRun?: boolean;
}

export interface ForwardInvoiceResult {
  emailId: string;
  forwardStatus: "forwarded" | "failed" | "skipped";
  destinationEmail: string | null;
  filename: string;
  isGenerated: boolean;
  provider: string;
  forwardedAt: string | null;
  messageId?: string;
  error?: string;
}

export interface BatchForwardOptions extends ForwardInvoiceOptions {
  limit?: number;
}

export interface BatchForwardSummary {
  totalFound: number;
  forwarded: number;
  failed: number;
  skipped: number;
  results: ForwardInvoiceResult[];
  errors: Array<{ emailId: string; error: string }>;
}

/**
 * Verwerkt en stuurt een afzonderlijke factuur-email door naar de boekhouding.
 */
export async function forwardInvoiceEmail(
  emailOrId: EmailRow | string,
  options?: ForwardInvoiceOptions
): Promise<ForwardInvoiceResult> {
  const supabase = options?.supabase || createAdminClient();
  let email: EmailRow;

  // 1. Haal email op indien ID is meegegeven
  if (typeof emailOrId === "string") {
    const { data, error } = await supabase
      .from("email")
      .select("*")
      .eq("id", emailOrId)
      .single();

    if (error || !data) {
      throw new InvoiceForwardError(
        `E-mail '${emailOrId}' niet gevonden: ${error?.message || "Not found"}`,
        { emailId: emailOrId, code: "not_found" }
      );
    }
    email = data as EmailRow;
  } else {
    email = emailOrId;
  }

  // 2. Controleer of factuur al doorgestuurd is
  if (email.forward_status === "forwarded") {
    return {
      emailId: email.id,
      forwardStatus: "forwarded",
      destinationEmail: null,
      filename: email.attachment_path || "factuur.pdf",
      isGenerated: false,
      provider: "already_forwarded",
      forwardedAt: email.forwarded_at,
    };
  }

  // 3. Haal de bijbehorende emailconnection op
  const { data: connectionData, error: connError } = await supabase
    .from("emailconnection")
    .select("*")
    .eq("id", email.emailbox_id)
    .single();

  if (connError || !connectionData) {
    throw new InvoiceForwardError(
      `E-mailconnectie '${email.emailbox_id}' voor mail ${email.id} niet gevonden`,
      { emailId: email.id, code: "connection_not_found" }
    );
  }
  const connection = connectionData as EmailConnectionRow;

  // 4. Haal het salonprofiel op via user_id
  const { data: profileData, error: profileError } = await supabase
    .from("profiles")
    .select("*")
    .eq("uuid_user", connection.user_id)
    .single();

  if (profileError || !profileData) {
    throw new InvoiceForwardError(
      `Gebruikersprofiel voor user '${connection.user_id}' niet gevonden`,
      { emailId: email.id, code: "profile_not_found" }
    );
  }
  const profile = profileData as ProfileRow;

  // 5. Controleer of het boekhoud-uploadadres is ingesteld
  const destinationEmail = profile.bookkeeping_upload_email?.trim();
  if (!destinationEmail) {
    // Markeer de email als mislukt zodat de gebruiker hierop geattendeerd wordt
    if (!options?.dryRun) {
      await supabase
        .from("email")
        .update({ forward_status: "failed" })
        .eq("id", email.id);
    }

    throw new InvoiceForwardError(
      `Geen boekhouding upload-e-mailadres ingesteld voor salon '${profile.company_name || connection.user_id}'`,
      { emailId: email.id, code: "missing_bookkeeping_email" }
    );
  }

  // 6. Haal of genereer het PDF-bestand
  let resolvedPdf: ResolvedPdf;
  try {
    resolvedPdf = await resolveInvoicePdf(email, connection, {
      fetchFn: options?.fetchFn,
      supabase,
      forceGenerated: options?.forceGeneratedPdf,
    });
  } catch (pdfErr: any) {
    if (!options?.dryRun) {
      await supabase
        .from("email")
        .update({ forward_status: "failed" })
        .eq("id", email.id);
    }
    throw new InvoiceForwardError(
      `Fout bij ophalen of genereren van PDF voor e-mail ${email.id}: ${pdfErr?.message || String(pdfErr)}`,
      { emailId: email.id, code: "pdf_resolution_failed", cause: pdfErr }
    );
  }

  // 7. Stel e-mailbericht samen
  const salonName = profile.company_name || "uw salon";
  const emailSubject = `[KamiFlow] Factuur: ${email.subject || "Zonder onderwerp"}`;
  const emailText = [
    `Beste administratie,`,
    ``,
    `Hierbij ontvangt u een automatisch doorgestuurde inkoopfactuur via KamiFlow voor ${salonName}.`,
    ``,
    `--- Factuurdetails ---`,
    `Afzender: ${email.sender || "Onbekend"}`,
    `Ontvangstdatum: ${email.received_date}`,
    `Origineel onderwerp: ${email.subject || "-"}`,
    `Bijlage: ${resolvedPdf.filename} (${resolvedPdf.isGenerated ? "automatisch omgezet naar PDF" : "originele PDF"})`,
    ``,
    `Met vriendelijke groet,`,
    `Het KamiFlow Automatiseringssysteem`,
  ].join("\n");

  if (options?.dryRun) {
    return {
      emailId: email.id,
      forwardStatus: "forwarded",
      destinationEmail,
      filename: resolvedPdf.filename,
      isGenerated: resolvedPdf.isGenerated,
      provider: "dry_run",
      forwardedAt: new Date().toISOString(),
      messageId: `dry_run_${Date.now()}`,
    };
  }

  // 8. Verstuur de e-mail met bijlage
  let sendResult: SendEmailResult;
  try {
    sendResult = await sendInvoiceEmail(
      {
        to: destinationEmail,
        subject: emailSubject,
        text: emailText,
        attachments: [
          {
            filename: resolvedPdf.filename,
            content: resolvedPdf.buffer,
            contentType: resolvedPdf.contentType,
          },
        ],
      },
      options?.senderOptions
    );
  } catch (sendErr: any) {
    await supabase
      .from("email")
      .update({ forward_status: "failed" })
      .eq("id", email.id);

    throw new InvoiceForwardError(
      `Verzending naar ${destinationEmail} mislukt: ${sendErr?.message || String(sendErr)}`,
      { emailId: email.id, code: "delivery_failed", cause: sendErr }
    );
  }

  // 9. Update de databasestatus naar 'forwarded'
  const forwardedAt = new Date().toISOString();
  const { error: updateError } = await supabase
    .from("email")
    .update({
      forward_status: "forwarded",
      forwarded_at: forwardedAt,
      attachment_path: resolvedPdf.filename,
    })
    .eq("id", email.id);

  if (updateError) {
    console.error(`Fout bij bijwerken status na verzending voor mail ${email.id}:`, updateError);
  }

  return {
    emailId: email.id,
    forwardStatus: "forwarded",
    destinationEmail,
    filename: resolvedPdf.filename,
    isGenerated: resolvedPdf.isGenerated,
    provider: sendResult.provider,
    forwardedAt,
    messageId: sendResult.messageId,
  };
}

/**
 * Zoekt alle openstaande e-mails die als factuur zijn gemarkeerd en stuurt ze door.
 */
export async function forwardPendingInvoices(
  options?: BatchForwardOptions
): Promise<BatchForwardSummary> {
  const supabase = options?.supabase || createAdminClient();
  const limit = options?.limit ?? 25;

  const summary: BatchForwardSummary = {
    totalFound: 0,
    forwarded: 0,
    failed: 0,
    skipped: 0,
    results: [],
    errors: [],
  };

  // 1. Haal e-mails op met forward_status = 'pending' (ruime scan zodat twijfelgevallen de wachtrij niet verstoppen)
  const { data: pendingEmails, error: emailError } = await supabase
    .from("email")
    .select("*")
    .eq("forward_status", "pending")
    .order("received_date", { ascending: true })
    .limit(Math.max(limit * 4, 100));

  if (emailError) {
    throw new Error(`Fout bij ophalen van openstaande e-mails: ${emailError.message}`);
  }

  const emails = (pendingEmails || []) as EmailRow[];
  if (emails.length === 0) {
    return summary;
  }

  // 2. Haal classificaties op om te controleren welke daadwerkelijk een factuur zijn
  const emailIds = emails.map((e) => e.id);
  const { data: classRows, error: classError } = await supabase
    .from("classification")
    .select("email_id, verdict")
    .in("email_id", emailIds)
    .eq("verdict", "invoice");

  if (classError) {
    throw new Error(`Fout bij controleren classificaties: ${classError.message}`);
  }

  const invoiceEmailIds = new Set((classRows || []).map((c) => c.email_id));

  // 3. Filter alleen e-mails die goedgekeurd zijn als 'invoice'
  const eligibleEmails = emails
    .filter((e) => invoiceEmailIds.has(e.id))
    .slice(0, limit);

  summary.totalFound = eligibleEmails.length;

  if (eligibleEmails.length === 0) {
    return summary;
  }

  // 4. Verwerk en stuur elke factuur door met foutisolatie
  for (const email of eligibleEmails) {
    try {
      const result = await forwardInvoiceEmail(email, options);
      summary.forwarded++;
      summary.results.push(result);
    } catch (err: any) {
      summary.failed++;
      const msg = err instanceof Error ? err.message : String(err);
      summary.errors.push({
        emailId: email.id,
        error: msg,
      });
      console.error(`Fout bij doorsturen van factuur ${email.id}:`, err);
    }
  }

  return summary;
}
