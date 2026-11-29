import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { PDFDocument } from "pdf-lib";
import {
  stripHtml,
  sanitizePdfText,
  generatePdfFromEmail,
  downloadAttachmentFromGmail,
  downloadAttachmentFromGraph,
  resolveInvoicePdf,
  sendInvoiceEmail,
  EmailDeliveryError,
  forwardInvoiceEmail,
  forwardPendingInvoices,
  InvoiceForwardError,
} from "@/lib/forwarding";
import * as forwardingModule from "@/lib/forwarding";
import { GET, POST } from "@/app/api/cron/forward-invoices/route";
import { EmailConnectionRow, EmailRow, ProfileRow } from "@/lib/database.types";

describe("Forwarding Module: PDF Utilities", () => {
  it("stripHtml strips HTML tags and normalizes whitespace", () => {
    const html = "<p>Factuurnummer <strong>INV-2026-001</strong><br>Totaalbedrag: € 150,00</p>";
    const stripped = stripHtml(html);
    expect(stripped).toContain("Factuurnummer INV-2026-001");
    expect(stripped).toContain("Totaalbedrag: € 150,00");
    expect(stripped).not.toContain("<p>");
    expect(stripped).not.toContain("<strong>");
  });

  it("sanitizePdfText replaces non-standard characters with safe alternatives", () => {
    const text = "Factuur ‘Wabi Sabi’ — Totaal: € 45,00";
    const sanitized = sanitizePdfText(text);
    expect(sanitized).toBe("Factuur 'Wabi Sabi' - Totaal: EUR  45,00");
  });

  it("generatePdfFromEmail creates a valid A4 PDF Buffer with header and metadata", async () => {
    const buffer = await generatePdfFromEmail({
      subject: "Inkoopfactuur Keune Haircosmetics",
      sender: "facturatie@keune.nl",
      receivedDate: "2026-11-20T10:00:00Z",
      body: "<p>Beste klant,<br>Hierbij uw factuur voor salonbestelling 89201.</p>",
      providerMessageId: "msg_keune_12345",
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);

    // Controleer de PDF magic header (%PDF-)
    const header = buffer.subarray(0, 5).toString("ascii");
    expect(header).toBe("%PDF-");
  });

  it("generatePdfFromEmail paginates long body content across multiple pages", async () => {
    const longBody = Array.from(
      { length: 120 },
      (_, i) => `Regel ${i + 1}: Bestelde haarverf tint 6.34 goud koperblond 60ml - Keune Tinta Color.`
    ).join("\n");

    const buffer = await generatePdfFromEmail({
      subject: "Grote Salonbestelling Wella Professionals",
      sender: "orders@wella.com",
      body: longBody,
    });

    expect(buffer.length).toBeGreaterThan(1000);
    const uint8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const loadedDoc = await PDFDocument.load(uint8);
    expect(loadedDoc.getPageCount()).toBeGreaterThanOrEqual(2);
  });
});

describe("Forwarding Module: Attachment Downloaders", () => {
  it("downloadAttachmentFromGmail decodes inline attachment data", async () => {
    const samplePdfContent = Buffer.from("%PDF-1.4 inline test");
    const base64Data = samplePdfContent.toString("base64url");

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        payload: {
          parts: [
            {
              filename: "factuur_wella.pdf",
              mimeType: "application/pdf",
              body: { data: base64Data },
            },
          ],
        },
      }),
    });

    const result = await downloadAttachmentFromGmail("valid_token", "msg_123", {
      fetchFn: mockFetch as any,
    });

    expect(result).not.toBeNull();
    expect(result?.filename).toBe("factuur_wella.pdf");
    expect(result?.buffer.toString("ascii")).toContain("%PDF-1.4 inline test");
  });

  it("downloadAttachmentFromGmail fetches attachment via attachmentId when data is not inline", async () => {
    const samplePdfContent = Buffer.from("%PDF-1.4 attachmentId test");
    const base64Data = samplePdfContent.toString("base64url");

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          payload: {
            parts: [
              {
                filename: "factuur_keune.pdf",
                mimeType: "application/pdf",
                body: { attachmentId: "att_9988" },
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          size: 1024,
          data: base64Data,
        }),
      });

    const result = await downloadAttachmentFromGmail("valid_token", "msg_123", {
      fetchFn: mockFetch as any,
    });

    expect(result).not.toBeNull();
    expect(result?.filename).toBe("factuur_keune.pdf");
    expect(result?.buffer.toString("ascii")).toContain("%PDF-1.4 attachmentId test");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("downloadAttachmentFromGmail returns null if no PDF parts exist", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        payload: {
          parts: [
            {
              filename: "nieuwsbrief.html",
              mimeType: "text/html",
              body: { data: "PGh0bWw+PC9odG1sPg==" },
            },
          ],
        },
      }),
    });

    const result = await downloadAttachmentFromGmail("valid_token", "msg_123", {
      fetchFn: mockFetch as any,
    });

    expect(result).toBeNull();
  });

  it("downloadAttachmentFromGraph decodes contentBytes directly", async () => {
    const samplePdfContent = Buffer.from("%PDF-1.4 graph test");
    const base64Data = samplePdfContent.toString("base64");

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        value: [
          {
            id: "att_graph_1",
            name: "factuur_davines.pdf",
            contentType: "application/pdf",
            contentBytes: base64Data,
          },
        ],
      }),
    });

    const result = await downloadAttachmentFromGraph("valid_token", "msg_graph_123", {
      fetchFn: mockFetch as any,
    });

    expect(result).not.toBeNull();
    expect(result?.filename).toBe("factuur_davines.pdf");
    expect(result?.buffer.toString("ascii")).toContain("%PDF-1.4 graph test");
  });

  it("downloadAttachmentFromGraph falls back to /$value when contentBytes is absent", async () => {
    const samplePdfContent = Buffer.from("%PDF-1.4 graph value test");

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          value: [
            {
              id: "att_stream_1",
              name: "factuur_loreal.pdf",
              contentType: "application/pdf",
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => samplePdfContent.buffer,
      });

    const result = await downloadAttachmentFromGraph("valid_token", "msg_graph_123", {
      fetchFn: mockFetch as any,
    });

    expect(result).not.toBeNull();
    expect(result?.filename).toBe("factuur_loreal.pdf");
    expect(result?.buffer.toString("ascii")).toContain("%PDF-1.4 graph value test");
  });
});

describe("Forwarding Module: resolveInvoicePdf", () => {
  const mockEmail: EmailRow = {
    id: "email_abc12345",
    emailbox_id: "conn_1",
    provider_message_id: "msg_keune_77",
    subject: "Factuur 2026-901",
    body: "Factuur overzicht salonbestelling",
    sender: "factuur@keune.nl",
    pdf_flag: false,
    received_date: "2026-11-20T10:00:00Z",
    attachment_path: null,
    forward_status: "pending",
    forwarded_at: null,
  };

  it("generates a PDF when email has pdf_flag = false", async () => {
    const result = await resolveInvoicePdf(mockEmail, null);
    expect(result.isGenerated).toBe(true);
    expect(result.filename).toBe("factuur_email_ab.pdf");
    expect(result.buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("generates a PDF when forceGenerated = true even if pdf_flag = true", async () => {
    const emailWithPdf: EmailRow = { ...mockEmail, pdf_flag: true };
    const result = await resolveInvoicePdf(emailWithPdf, null, { forceGenerated: true });
    expect(result.isGenerated).toBe(true);
  });

  it("falls back to generated PDF if downloading original PDF fails", async () => {
    const emailWithPdf: EmailRow = { ...mockEmail, pdf_flag: true };
    const mockConnection: EmailConnectionRow = {
      id: "conn_1",
      user_id: "usr_1",
      email_address: "salon@gmail.com",
      email_provider: "gmail",
      is_active: true,
      provider_auth_token: "encrypted_token",
      provider_refresh_token: "encrypted_refresh",
      token_expires_at: new Date(Date.now() + 3600000).toISOString(),
      provider_auth_token_last_refresh: new Date().toISOString(),
      mailbox_last_sync: null,
    };

    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => "Message not found",
    });

    const result = await resolveInvoicePdf(emailWithPdf, mockConnection, {
      fetchFn: mockFetch as any,
    });

    expect(result.isGenerated).toBe(true);
    expect(result.buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });
});

describe("Forwarding Module: Email Sender Service", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("sends invoice via Resend API when RESEND_API_KEY is configured", async () => {
    process.env.RESEND_API_KEY = "re_test_key_123";
    delete process.env.POSTMARK_SERVER_TOKEN;
    delete process.env.MOCK_EMAIL_SEND;

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: "resend_msg_abc" }),
    });

    const result = await sendInvoiceEmail(
      {
        to: "administratie@moneybird.com",
        subject: "[KamiFlow] Factuur Keune",
        text: "Factuur doorgestuurd.",
        attachments: [
          {
            filename: "factuur.pdf",
            content: Buffer.from("%PDF-1.4 test"),
          },
        ],
      },
      { fetchFn: mockFetch as any }
    );

    expect(result.success).toBe(true);
    expect(result.provider).toBe("resend");
    expect(result.messageId).toBe("resend_msg_abc");
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer re_test_key_123",
        }),
      })
    );
  });

  it("sends invoice via Postmark API when POSTMARK_SERVER_TOKEN is configured", async () => {
    delete process.env.RESEND_API_KEY;
    process.env.POSTMARK_SERVER_TOKEN = "postmark_test_token";
    delete process.env.MOCK_EMAIL_SEND;

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ MessageID: "postmark_msg_xyz" }),
    });

    const result = await sendInvoiceEmail(
      {
        to: "upload@exactonline.nl",
        subject: "[KamiFlow] Factuur Wella",
        text: "Factuur doorgestuurd.",
        attachments: [
          {
            filename: "factuur.pdf",
            content: Buffer.from("%PDF-1.4 test"),
          },
        ],
      },
      { fetchFn: mockFetch as any }
    );

    expect(result.success).toBe(true);
    expect(result.provider).toBe("postmark");
    expect(result.messageId).toBe("postmark_msg_xyz");
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.postmarkapp.com/email",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "X-Postmark-Server-Token": "postmark_test_token",
        }),
      })
    );
  });

  it("uses mock provider when MOCK_EMAIL_SEND=true or mock option is passed", async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.POSTMARK_SERVER_TOKEN;

    const result = await sendInvoiceEmail(
      {
        to: "upload@moneybird.com",
        subject: "Test Factuur",
        text: "Mock text",
        attachments: [],
      },
      { mock: true }
    );

    expect(result.success).toBe(true);
    expect(result.provider).toBe("mock");
  });

  it("throws EmailDeliveryError when neither service is configured and mock is false", async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.POSTMARK_SERVER_TOKEN;
    delete process.env.MOCK_EMAIL_SEND;
    const oldNodeEnv = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = "production";

    await expect(
      sendInvoiceEmail(
        {
          to: "upload@moneybird.com",
          subject: "Test Factuur",
          text: "Mock text",
          attachments: [],
        },
        { mock: false }
      )
    ).rejects.toThrow(EmailDeliveryError);

    (process.env as any).NODE_ENV = oldNodeEnv;
  });
});

describe("Forwarding Module: forwardInvoiceEmail & Batch Processing", () => {
  const fakeProfile: ProfileRow = {
    uuid_user: "usr_salon_1",
    first_name: "Yorben",
    last_name: "Roodenburg",
    company_name: "HairSalon Wabi Sabi",
    company_address: "Markt 1, Born",
    company_vat_number: "NL123456789B01",
    bookkeeping_upload_email: "wabisabi@moneybird.com",
    mollie_customer_id: null,
    mollie_subscription_id: null,
    subscription_status: "active",
    plan_tier: "pro",
    current_period_end: null,
    deletion_requested_at: null,
  };

  const fakeConnection: EmailConnectionRow = {
    id: "conn_1",
    user_id: "usr_salon_1",
    email_address: "salon@wabisabi.nl",
    email_provider: "gmail",
    is_active: true,
    provider_auth_token: "enc_token",
    provider_refresh_token: "enc_refresh",
    token_expires_at: new Date(Date.now() + 3600000).toISOString(),
    provider_auth_token_last_refresh: new Date().toISOString(),
    mailbox_last_sync: new Date().toISOString(),
  };

  const fakeEmail: EmailRow = {
    id: "em_1",
    emailbox_id: "conn_1",
    provider_message_id: "msg_wella_42",
    subject: "Factuur Wella Professionals 2026-11",
    body: "Geachte salonhouder, zie bijgevoegde factuur.",
    sender: "facturen@wella.nl",
    pdf_flag: false,
    received_date: "2026-11-21T12:00:00Z",
    attachment_path: null,
    forward_status: "pending",
    forwarded_at: null,
  };

  function createMockSupabase(overrides?: {
    emailRow?: EmailRow;
    connectionRow?: EmailConnectionRow;
    profileRow?: ProfileRow | null;
  }) {
    const emailToReturn = overrides?.emailRow || fakeEmail;
    const connToReturn = overrides?.connectionRow || fakeConnection;
    const profileToReturn = overrides?.profileRow !== undefined ? overrides.profileRow : fakeProfile;

    const updateSpy = vi.fn().mockReturnValue({
      eq: vi.fn().mockResolvedValue({ error: null }),
    });

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "email") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn((col: string, val: any) => {
                if (col === "id") {
                  return {
                    single: vi.fn().mockResolvedValue({ data: emailToReturn, error: null }),
                  };
                }
                if (col === "forward_status") {
                  return {
                    order: vi.fn(() => ({
                      limit: vi.fn().mockResolvedValue({
                        data: [emailToReturn],
                        error: null,
                      }),
                    })),
                  };
                }
                return { single: vi.fn().mockResolvedValue({ data: null, error: null }) };
              }),
            })),
            update: updateSpy,
          };
        }
        if (table === "emailconnection") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({ data: connToReturn, error: null }),
              })),
            })),
          };
        }
        if (table === "profiles") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: profileToReturn,
                  error: profileToReturn ? null : { message: "Profile not found" },
                }),
              })),
            })),
          };
        }
        if (table === "classification") {
          return {
            select: vi.fn(() => ({
              in: vi.fn(() => ({
                eq: vi.fn().mockResolvedValue({
                  data: [{ email_id: emailToReturn.id, verdict: "invoice" }],
                  error: null,
                }),
              })),
            })),
          };
        }
        return {};
      }),
    };

    return { mockSupabase, updateSpy };
  }

  it("forwardInvoiceEmail forwards invoice, updates status to 'forwarded' and records forwarded_at", async () => {
    const { mockSupabase, updateSpy } = createMockSupabase();

    const result = await forwardInvoiceEmail(fakeEmail, {
      supabase: mockSupabase as any,
      senderOptions: { mock: true },
    });

    expect(result.forwardStatus).toBe("forwarded");
    expect(result.destinationEmail).toBe("wabisabi@moneybird.com");
    expect(result.filename).toContain("factuur_");
    expect(result.provider).toBe("mock");

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        forward_status: "forwarded",
        forwarded_at: expect.any(String),
      })
    );
  });

  it("forwardInvoiceEmail returns early if email was already forwarded", async () => {
    const alreadyForwarded: EmailRow = {
      ...fakeEmail,
      forward_status: "forwarded",
      forwarded_at: "2026-11-22T08:00:00Z",
    };
    const { mockSupabase, updateSpy } = createMockSupabase({ emailRow: alreadyForwarded });

    const result = await forwardInvoiceEmail(alreadyForwarded, {
      supabase: mockSupabase as any,
    });

    expect(result.forwardStatus).toBe("forwarded");
    expect(result.provider).toBe("already_forwarded");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("forwardInvoiceEmail marks email as failed when bookkeeping_upload_email is missing", async () => {
    const profileWithoutUploadEmail: ProfileRow = {
      ...fakeProfile,
      bookkeeping_upload_email: null,
    };
    const { mockSupabase, updateSpy } = createMockSupabase({
      profileRow: profileWithoutUploadEmail,
    });

    await expect(
      forwardInvoiceEmail(fakeEmail, {
        supabase: mockSupabase as any,
      })
    ).rejects.toThrow("Geen boekhouding upload-e-mailadres ingesteld");

    expect(updateSpy).toHaveBeenCalledWith({ forward_status: "failed" });
  });

  it("forwardInvoiceEmail respects dryRun mode without sending or updating database", async () => {
    const { mockSupabase, updateSpy } = createMockSupabase();

    const result = await forwardInvoiceEmail(fakeEmail, {
      supabase: mockSupabase as any,
      dryRun: true,
    });

    expect(result.provider).toBe("dry_run");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("forwardPendingInvoices batches open invoices and reports summary", async () => {
    const { mockSupabase } = createMockSupabase();

    const summary = await forwardPendingInvoices({
      supabase: mockSupabase as any,
      senderOptions: { mock: true },
    });

    expect(summary.totalFound).toBe(1);
    expect(summary.forwarded).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.results.length).toBe(1);
    expect(summary.errors.length).toBe(0);
  });
});

describe("Forward Cron Route Handler (/api/cron/forward-invoices)", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns 500 when CRON_SECRET is not configured on the server", async () => {
    delete process.env.CRON_SECRET;
    const req = new NextRequest("http://localhost:3002/api/cron/forward-invoices");
    const res = await GET(req);

    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain("CRON_SECRET is niet ingesteld");
  });

  it("returns 401 when request is not authorized", async () => {
    process.env.CRON_SECRET = "super_secret_forward_key";
    const req = new NextRequest("http://localhost:3002/api/cron/forward-invoices", {
      headers: { Authorization: "Bearer wrong_key" },
    });
    const res = await GET(req);

    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain("Niet geautoriseerd");
  });

  it("returns 200 with summary when valid CRON_SECRET is provided in Bearer header", async () => {
    process.env.CRON_SECRET = "super_secret_forward_key";
    vi.spyOn(forwardingModule, "forwardPendingInvoices").mockResolvedValueOnce({
      totalFound: 1,
      forwarded: 1,
      failed: 0,
      skipped: 0,
      results: [
        {
          emailId: "em_1",
          forwardStatus: "forwarded",
          destinationEmail: "wabisabi@moneybird.com",
          filename: "factuur_em_1.pdf",
          isGenerated: false,
          provider: "resend",
          forwardedAt: "2026-11-25T14:00:00Z",
        },
      ],
      errors: [],
    });

    const req = new NextRequest("http://localhost:3002/api/cron/forward-invoices?dryRun=true", {
      headers: { Authorization: "Bearer super_secret_forward_key" },
    });
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.summary.forwarded).toBe(1);
    expect(json.timestamp).toBeDefined();
  });

  it("handles POST request with JSON body options", async () => {
    process.env.CRON_SECRET = "super_secret_forward_key";
    vi.spyOn(forwardingModule, "forwardPendingInvoices").mockResolvedValueOnce({
      totalFound: 2,
      forwarded: 2,
      failed: 0,
      skipped: 0,
      results: [],
      errors: [],
    });

    const req = new NextRequest("http://localhost:3002/api/cron/forward-invoices", {
      method: "POST",
      headers: {
        "x-cron-secret": "super_secret_forward_key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        limit: 5,
        dryRun: true,
      }),
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.summary.forwarded).toBe(2);
  });

  it("returns 500 when forwardPendingInvoices throws an unhandled error", async () => {
    process.env.CRON_SECRET = "super_secret_forward_key";
    vi.spyOn(forwardingModule, "forwardPendingInvoices").mockRejectedValueOnce(
      new Error("SMTP server connection timeout")
    );

    const req = new NextRequest("http://localhost:3002/api/cron/forward-invoices", {
      headers: { Authorization: "Bearer super_secret_forward_key" },
    });

    const res = await GET(req);
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain("Doorsturen van facturen mislukt");
    expect(json.message).toContain("SMTP server connection timeout");
  });
});
