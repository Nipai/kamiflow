import { SupabaseClient } from "@supabase/supabase-js";
import {
  Database,
  EmailConnectionRow,
  EmailInsert,
  EmailRow,
  ForwardStatus,
  Provider,
} from "@/lib/database.types";
import { getValidAccessToken, TokenRefreshError } from "@/lib/tokens";
import { createAdminClient } from "@/lib/supabase/admin";

export class MailboxFetchError extends Error {
  public readonly connectionId?: string;
  public readonly provider?: Provider;
  public readonly status?: number;
  public readonly code?: string;

  constructor(
    message: string,
    options?: {
      connectionId?: string;
      provider?: Provider;
      status?: number;
      code?: string;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = "MailboxFetchError";
    this.connectionId = options?.connectionId;
    this.provider = options?.provider;
    this.status = options?.status;
    this.code = options?.code;
    if (options?.cause) {
      this.cause = options.cause;
    }
  }
}

export interface RawFetchedMessage {
  providerMessageId: string;
  subject: string | null;
  body: string | null;
  sender: string | null;
  receivedDate: string;
  hasPdf: boolean;
  attachmentName: string | null;
}

export interface FetchMailboxOptions {
  supabase?: SupabaseClient<Database>;
  maxResults?: number;
  bufferSeconds?: number;
  forceRefresh?: boolean;
  since?: string | null;
  fetchFn?: typeof fetch;
}

export interface FetchMailboxResult {
  connectionId: string;
  emailAddress: string;
  provider: Provider;
  emailsFetched: number;
  newEmailsSaved: number;
  savedEmails: EmailRow[];
  lastSync: string;
  error?: string;
}

export interface SyncAllMailboxesOptions {
  supabase?: SupabaseClient<Database>;
  maxResults?: number;
  bufferSeconds?: number;
  forceRefresh?: boolean;
  fetchFn?: typeof fetch;
}

export interface SyncAllMailboxesSummary {
  totalConnections: number;
  synced: number;
  failed: number;
  totalNewEmails: number;
  results: FetchMailboxResult[];
  errors: Array<{
    id: string;
    email: string;
    provider: Provider;
    error: string;
  }>;
}

/**
 * Decodeert base64 en base64url strings veilig in Node.js en browser environments.
 */
export function decodeBase64(str: string): string {
  if (!str) return "";
  try {
    const cleanStr = str.replace(/-/g, "+").replace(/_/g, "/");
    if (typeof Buffer !== "undefined") {
      return Buffer.from(cleanStr, "base64").toString("utf-8");
    }
    return atob(cleanStr);
  } catch {
    return str;
  }
}

/**
 * Converteert een raw Gmail API message response naar een genormaliseerd RawFetchedMessage.
 */
export function parseGmailMessage(message: any): RawFetchedMessage {
  const payload = message?.payload || {};
  const headers = Array.isArray(payload.headers) ? payload.headers : [];

  const getHeader = (name: string): string | null => {
    const found = headers.find(
      (h: any) => h?.name?.toLowerCase() === name.toLowerCase()
    );
    return found?.value ?? null;
  };

  const subject = getHeader("subject");
  const sender = getHeader("from");

  // Bepaal de ontvangstdatum: internalDate (ms) -> Date header -> nu
  let receivedDate = new Date().toISOString();
  if (message?.internalDate) {
    const timestamp = parseInt(message.internalDate, 10);
    if (!Number.isNaN(timestamp)) {
      receivedDate = new Date(timestamp).toISOString();
    }
  } else if (getHeader("date")) {
    const parsed = new Date(getHeader("date")!);
    if (!Number.isNaN(parsed.getTime())) {
      receivedDate = parsed.toISOString();
    }
  }

  let plainBody: string | null = null;
  let htmlBody: string | null = null;
  let hasPdf = false;
  let attachmentName: string | null = null;

  // Controleer top-level payload body
  if (payload.body?.data) {
    const mimeType = (payload.mimeType || "").toLowerCase();
    const decoded = decodeBase64(payload.body.data);
    if (mimeType.includes("html")) {
      htmlBody = decoded;
    } else {
      plainBody = decoded;
    }
  }

  // Traverseer geneste parts (multipart/mixed, multipart/alternative, attachments)
  function traverseParts(parts?: any[]) {
    if (!Array.isArray(parts)) return;

    for (const part of parts) {
      const mimeType = (part.mimeType || "").toLowerCase();
      const filename = (part.filename || "").trim();

      // PDF herkenning op mimeType of .pdf extensie
      if (
        mimeType === "application/pdf" ||
        mimeType.includes("pdf") ||
        filename.toLowerCase().endsWith(".pdf")
      ) {
        hasPdf = true;
        if (!attachmentName && filename) {
          attachmentName = filename;
        }
      }

      if (mimeType === "text/plain" && part.body?.data && !plainBody) {
        plainBody = decodeBase64(part.body.data);
      } else if (mimeType === "text/html" && part.body?.data && !htmlBody) {
        htmlBody = decodeBase64(part.body.data);
      }

      if (part.parts) {
        traverseParts(part.parts);
      }
    }
  }

  if (payload.parts) {
    traverseParts(payload.parts);
  }

  // Inhoud: platte tekst heeft voorkeur voor LLM/ML, anders HTML, anders snippet
  const body = plainBody || htmlBody || message?.snippet || null;

  return {
    providerMessageId: message?.id || "",
    subject,
    body,
    sender,
    receivedDate,
    hasPdf,
    attachmentName,
  };
}

/**
 * Converteert een raw Microsoft Graph API message response naar een genormaliseerd RawFetchedMessage.
 */
export function parseGraphMessage(
  message: any,
  attachments?: any[]
): RawFetchedMessage {
  const subject = message?.subject || null;
  const sender = message?.from?.emailAddress?.name
    ? `${message.from.emailAddress.name} <${message.from.emailAddress.address}>`
    : message?.from?.emailAddress?.address || null;

  let receivedDate = new Date().toISOString();
  if (message?.receivedDateTime) {
    const parsed = new Date(message.receivedDateTime);
    if (!Number.isNaN(parsed.getTime())) {
      receivedDate = parsed.toISOString();
    }
  }

  const body = message?.body?.content || message?.bodyPreview || null;

  let hasPdf = false;
  let attachmentName: string | null = null;

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      const contentType = (att.contentType || "").toLowerCase();
      const name = (att.name || "").trim();

      if (
        contentType === "application/pdf" ||
        contentType.includes("pdf") ||
        name.toLowerCase().endsWith(".pdf")
      ) {
        hasPdf = true;
        if (!attachmentName && name) {
          attachmentName = name;
        }
      }
    }
  }

  return {
    providerMessageId: message?.id || "",
    subject,
    body,
    sender,
    receivedDate,
    hasPdf,
    attachmentName,
  };
}

/**
 * Haalt recente e-mailberichten op via de Gmail REST API v1.
 */
export async function fetchGmailMessages(
  accessToken: string,
  options?: {
    maxResults?: number;
    since?: string | null;
    fetchFn?: typeof fetch;
  }
): Promise<RawFetchedMessage[]> {
  const customFetch = options?.fetchFn || fetch;
  const maxResults = options?.maxResults ?? 20;
  let query = "";

  if (options?.since) {
    const sinceDate = new Date(options.since);
    if (!Number.isNaN(sinceDate.getTime())) {
      const seconds = Math.floor(sinceDate.getTime() / 1000);
      query = `after:${seconds}`;
    }
  }

  const listUrl = new URL(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages"
  );
  listUrl.searchParams.set("maxResults", Math.min(maxResults, 100).toString());
  if (query) {
    listUrl.searchParams.set("q", query);
  }

  let listRes: Response;
  try {
    listRes = await customFetch(listUrl.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
  } catch (err: any) {
    throw new MailboxFetchError(
      `Netwerkfout bij aanroepen Gmail messages list: ${err.message}`,
      { provider: "gmail", code: "network_error", cause: err }
    );
  }

  if (!listRes.ok) {
    const errText = await listRes.text();
    throw new MailboxFetchError(
      `Gmail API messages list mislukt (${listRes.status}): ${errText}`,
      { provider: "gmail", status: listRes.status }
    );
  }

  const listData = await listRes.json();
  const messageItems = listData?.messages || [];
  if (messageItems.length === 0) {
    return [];
  }

  // Haal volledige details per e-mail op
  const detailPromises = messageItems.map(
    async (item: { id: string }): Promise<RawFetchedMessage> => {
      let detailRes: Response;
      try {
        detailRes = await customFetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${item.id}?format=full`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              Accept: "application/json",
            },
          }
        );
      } catch (err: any) {
        throw new MailboxFetchError(
          `Netwerkfout bij ophalen Gmail bericht '${item.id}': ${err.message}`,
          { provider: "gmail", code: "network_error", cause: err }
        );
      }

      if (!detailRes.ok) {
        const errText = await detailRes.text();
        throw new MailboxFetchError(
          `Gmail API get message '${item.id}' mislukt (${detailRes.status}): ${errText}`,
          { provider: "gmail", status: detailRes.status }
        );
      }

      const detailData = await detailRes.json();
      return parseGmailMessage(detailData);
    }
  );

  return await Promise.all(detailPromises);
}

/**
 * Haalt recente e-mailberichten op via de Microsoft Graph API v1.0.
 */
export async function fetchOutlookMessages(
  accessToken: string,
  options?: {
    maxResults?: number;
    since?: string | null;
    fetchFn?: typeof fetch;
  }
): Promise<RawFetchedMessage[]> {
  const customFetch = options?.fetchFn || fetch;
  const maxResults = options?.maxResults ?? 20;

  const url = new URL("https://graph.microsoft.com/v1.0/me/messages");
  url.searchParams.set(
    "$select",
    "id,subject,body,bodyPreview,from,receivedDateTime,hasAttachments"
  );
  url.searchParams.set("$top", Math.min(maxResults, 100).toString());
  url.searchParams.set("$orderby", "receivedDateTime desc");

  if (options?.since) {
    const sinceDate = new Date(options.since);
    if (!Number.isNaN(sinceDate.getTime())) {
      url.searchParams.set(
        "$filter",
        `receivedDateTime gt ${sinceDate.toISOString()}`
      );
    }
  }

  let res: Response;
  try {
    res = await customFetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
  } catch (err: any) {
    throw new MailboxFetchError(
      `Netwerkfout bij aanroepen Microsoft Graph API: ${err.message}`,
      { provider: "outlook", code: "network_error", cause: err }
    );
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new MailboxFetchError(
      `Microsoft Graph API messages list mislukt (${res.status}): ${errText}`,
      { provider: "outlook", status: res.status }
    );
  }

  const data = await res.json();
  const messages = data?.value || [];

  // Haal eventuele bijlagen op voor berichten met hasAttachments = true
  const results = await Promise.all(
    messages.map(async (msg: any): Promise<RawFetchedMessage> => {
      let attachments: any[] = [];
      if (msg.hasAttachments) {
        try {
          const attRes = await customFetch(
            `https://graph.microsoft.com/v1.0/me/messages/${msg.id}/attachments?$select=id,name,contentType,size`,
            {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: "application/json",
              },
            }
          );
          if (attRes.ok) {
            const attData = await attRes.json();
            attachments = attData?.value || [];
          }
        } catch {
          // Bijlage-metadata niet fataal voor bericht
        }
      }
      return parseGraphMessage(msg, attachments);
    })
  );

  return results;
}

/**
 * Haalt recente e-mails op voor een specifieke mailboxverbinding,
 * verwerkt ontdubbeling ten opzichte van de database, slaat nieuwe records op
 * in de `email` tabel en werkt de `mailbox_last_sync` timestamp bij.
 */
export async function fetchEmailsForConnection(
  connectionOrId: EmailConnectionRow | string,
  options?: FetchMailboxOptions
): Promise<FetchMailboxResult> {
  const supabase = options?.supabase || createAdminClient();
  let connection: EmailConnectionRow;

  if (typeof connectionOrId === "string") {
    const { data, error } = await supabase
      .from("emailconnection")
      .select("*")
      .eq("id", connectionOrId)
      .single();

    if (error || !data) {
      throw new MailboxFetchError(
        `E-mailconnectie '${connectionOrId}' niet gevonden: ${error?.message || "Not found"}`,
        { connectionId: connectionOrId, code: "not_found" }
      );
    }
    connection = data as EmailConnectionRow;
  } else {
    connection = connectionOrId;
  }

  const now = new Date().toISOString();

  if (!connection.is_active) {
    return {
      connectionId: connection.id,
      emailAddress: connection.email_address,
      provider: connection.email_provider,
      emailsFetched: 0,
      newEmailsSaved: 0,
      savedEmails: [],
      lastSync: connection.mailbox_last_sync || now,
      error: "Connectie is inactief",
    };
  }

  // 1. Zorg voor een gegarandeerd geldig access token
  let accessToken: string;
  try {
    const tokenResult = await getValidAccessToken(connection, {
      supabase,
      bufferSeconds: options?.bufferSeconds,
      force: options?.forceRefresh,
    });
    accessToken = tokenResult.accessToken;
  } catch (tokenErr: any) {
    if (tokenErr instanceof TokenRefreshError) {
      throw new MailboxFetchError(
        `Token refresh fout voor mailbox ${connection.email_address}: ${tokenErr.message}`,
        {
          connectionId: connection.id,
          provider: connection.email_provider,
          code: tokenErr.code,
          status: tokenErr.status,
          cause: tokenErr,
        }
      );
    }
    throw new MailboxFetchError(
      `Fout bij ophalen access token: ${tokenErr?.message || "Onbekende fout"}`,
      {
        connectionId: connection.id,
        provider: connection.email_provider,
        code: "token_error",
        cause: tokenErr,
      }
    );
  }

  // 2. E-mails ophalen bij de betreffende provider
  let rawMessages: RawFetchedMessage[] = [];
  const since =
    options?.since !== undefined ? options.since : connection.mailbox_last_sync;

  if (connection.email_provider === "gmail") {
    rawMessages = await fetchGmailMessages(accessToken, {
      maxResults: options?.maxResults,
      since,
      fetchFn: options?.fetchFn,
    });
  } else if (connection.email_provider === "outlook") {
    rawMessages = await fetchOutlookMessages(accessToken, {
      maxResults: options?.maxResults,
      since,
      fetchFn: options?.fetchFn,
    });
  } else {
    throw new MailboxFetchError(
      `Provider '${connection.email_provider}' wordt niet ondersteund voor mailbox synchronisatie.`,
      { connectionId: connection.id, provider: connection.email_provider, code: "unsupported_provider" }
    );
  }

  if (rawMessages.length === 0) {
    // Werk last_sync bij zelfs als er geen nieuwe mails zijn
    await supabase
      .from("emailconnection")
      .update({ mailbox_last_sync: now })
      .eq("id", connection.id);

    return {
      connectionId: connection.id,
      emailAddress: connection.email_address,
      provider: connection.email_provider,
      emailsFetched: 0,
      newEmailsSaved: 0,
      savedEmails: [],
      lastSync: now,
    };
  }

  // 3. Ontdubbeling: controleer welke provider_message_ids al bestaan voor deze mailbox
  const messageIds = rawMessages
    .map((m) => m.providerMessageId)
    .filter(Boolean);

  let newMessages = rawMessages;
  if (messageIds.length > 0) {
    const { data: existingRows, error: checkError } = await supabase
      .from("email")
      .select("provider_message_id")
      .eq("emailbox_id", connection.id)
      .in("provider_message_id", messageIds);

    if (checkError) {
      throw new MailboxFetchError(
        `Fout bij controleren bestaande e-mails in database: ${checkError.message}`,
        { connectionId: connection.id, provider: connection.email_provider, code: "database_error" }
      );
    }

    const existingSet = new Set(
      (existingRows || []).map((r: any) => r.provider_message_id)
    );
    newMessages = rawMessages.filter(
      (m) => !existingSet.has(m.providerMessageId)
    );
  }

  let savedEmails: EmailRow[] = [];

  // 4. Nieuwe e-mails opslaan
  if (newMessages.length > 0) {
    const inserts: EmailInsert[] = newMessages.map((m) => ({
      emailbox_id: connection.id,
      provider_message_id: m.providerMessageId,
      subject: m.subject,
      body: m.body,
      sender: m.sender,
      pdf_flag: m.hasPdf,
      received_date: m.receivedDate,
      attachment_path: m.attachmentName || null,
      forward_status: "pending" as ForwardStatus,
    }));

    const { data: inserted, error: insertError } = await supabase
      .from("email")
      .insert(inserts)
      .select();

    if (insertError) {
      throw new MailboxFetchError(
        `Fout bij opslaan van nieuwe e-mails in database: ${insertError.message}`,
        { connectionId: connection.id, provider: connection.email_provider, code: "database_error" }
      );
    }

    savedEmails = (inserted || []) as EmailRow[];
  }

  // 5. Werk mailbox_last_sync bij
  await supabase
    .from("emailconnection")
    .update({ mailbox_last_sync: now })
    .eq("id", connection.id);

  return {
    connectionId: connection.id,
    emailAddress: connection.email_address,
    provider: connection.email_provider,
    emailsFetched: rawMessages.length,
    newEmailsSaved: savedEmails.length,
    savedEmails,
    lastSync: now,
  };
}

/**
 * Synchroniseert alle actieve e-mailverbindingen in de applicatie.
 */
export async function syncAllActiveMailboxes(
  options?: SyncAllMailboxesOptions
): Promise<SyncAllMailboxesSummary> {
  const supabase = options?.supabase || createAdminClient();

  const { data: connections, error } = await supabase
    .from("emailconnection")
    .select("*")
    .eq("is_active", true);

  if (error) {
    throw new MailboxFetchError(
      `Fout bij ophalen actieve e-mailverbindingen: ${error.message}`,
      { code: "database_error" }
    );
  }

  const activeConns = (connections || []) as EmailConnectionRow[];
  const summary: SyncAllMailboxesSummary = {
    totalConnections: activeConns.length,
    synced: 0,
    failed: 0,
    totalNewEmails: 0,
    results: [],
    errors: [],
  };

  const settledResults = await Promise.allSettled(
    activeConns.map((conn) =>
      fetchEmailsForConnection(conn, {
        supabase,
        maxResults: options?.maxResults,
        bufferSeconds: options?.bufferSeconds,
        forceRefresh: options?.forceRefresh,
        fetchFn: options?.fetchFn,
      })
    )
  );

  for (let i = 0; i < settledResults.length; i++) {
    const res = settledResults[i];
    const conn = activeConns[i];

    if (res.status === "fulfilled") {
      summary.synced++;
      summary.totalNewEmails += res.value.newEmailsSaved;
      summary.results.push(res.value);
    } else {
      summary.failed++;
      const reason = res.reason;
      const errorMessage =
        reason instanceof Error ? reason.message : String(reason);
      summary.errors.push({
        id: conn.id,
        email: conn.email_address,
        provider: conn.email_provider,
        error: errorMessage,
      });
    }
  }

  return summary;
}
