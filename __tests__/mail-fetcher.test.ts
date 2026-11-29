import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  decodeBase64,
  parseGmailMessage,
  parseGraphMessage,
  fetchGmailMessages,
  fetchOutlookMessages,
  fetchEmailsForConnection,
  syncAllActiveMailboxes,
  MailboxFetchError,
} from "@/lib/mail/fetcher";
import * as tokensModule from "@/lib/tokens";
import { EmailConnectionRow, EmailRow } from "@/lib/database.types";

describe("Mailbox Fetcher (lib/mail/fetcher.ts)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("decodeBase64", () => {
    it("returns empty string for falsy input", () => {
      expect(decodeBase64("")).toBe("");
      expect(decodeBase64(null as any)).toBe("");
    });

    it("decodes standard base64 correctly", () => {
      // "Factuur kapsalon" in base64: "RmFjdHV1ciBrYXBzYWxvbg=="
      expect(decodeBase64("RmFjdHV1ciBrYXBzYWxvbg==")).toBe("Factuur kapsalon");
    });

    it("decodes base64url characters (- and _) correctly", () => {
      // Test with characters that use - and _
      const original = "Wabi-Sabi & KamiFlow ~ 100% rust";
      const base64url = Buffer.from(original, "utf-8")
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
      expect(decodeBase64(base64url)).toBe(original);
    });
  });

  describe("parseGmailMessage", () => {
    it("extracts subject, sender, and receivedDate from headers and internalDate", () => {
      const raw = {
        id: "msg-gmail-1",
        internalDate: "1732532400000", // 2024-11-25T11:00:00.000Z
        payload: {
          headers: [
            { name: "Subject", value: "Factuur Kappersproducten BV" },
            { name: "From", value: "Groothandel <factuur@kappers.nl>" },
          ],
          parts: [],
        },
      };

      const result = parseGmailMessage(raw);

      expect(result.providerMessageId).toBe("msg-gmail-1");
      expect(result.subject).toBe("Factuur Kappersproducten BV");
      expect(result.sender).toBe("Groothandel <factuur@kappers.nl>");
      expect(result.receivedDate).toBe(new Date(1732532400000).toISOString());
      expect(result.hasPdf).toBe(false);
      expect(result.attachmentName).toBeNull();
    });

    it("detects PDF attachments and extracts plain text body from multipart", () => {
      const plainText = "Beste Yorben, hierbij uw inkoopfactuur.";
      const raw = {
        id: "msg-gmail-2",
        snippet: "Snippet fallback",
        payload: {
          headers: [
            { name: "Subject", value: "Uw bestelling #4029" },
            { name: "From", value: "L'Oréal <bestellingen@loreal.com>" },
            { name: "Date", value: "2026-11-20T10:30:00Z" },
          ],
          parts: [
            {
              mimeType: "text/plain",
              filename: "",
              body: {
                data: Buffer.from(plainText, "utf-8").toString("base64"),
              },
            },
            {
              mimeType: "application/pdf",
              filename: "Factuur_4029.pdf",
              body: {
                attachmentId: "att-123",
              },
            },
          ],
        },
      };

      const result = parseGmailMessage(raw);

      expect(result.body).toBe(plainText);
      expect(result.hasPdf).toBe(true);
      expect(result.attachmentName).toBe("Factuur_4029.pdf");
    });

    it("detects PDF by .pdf filename extension even if mimeType is octet-stream", () => {
      const raw = {
        id: "msg-gmail-3",
        payload: {
          headers: [{ name: "Subject", value: "Factuur bijlage" }],
          parts: [
            {
              mimeType: "application/octet-stream",
              filename: "nota-salon.PDF",
              body: {},
            },
          ],
        },
      };

      const result = parseGmailMessage(raw);
      expect(result.hasPdf).toBe(true);
      expect(result.attachmentName).toBe("nota-salon.PDF");
    });

    it("falls back to snippet when neither plain nor html body exists", () => {
      const raw = {
        id: "msg-gmail-4",
        snippet: "Alleen een korte snippet preview",
        payload: {
          headers: [{ name: "Subject", value: "Melding" }],
          parts: [],
        },
      };

      const result = parseGmailMessage(raw);
      expect(result.body).toBe("Alleen een korte snippet preview");
    });
  });

  describe("parseGraphMessage", () => {
    it("extracts sender with name and email, body content, and receivedDateTime", () => {
      const rawMsg = {
        id: "graph-msg-1",
        subject: "Wabi-Sabi Factuur November",
        from: {
          emailAddress: {
            name: "Haarcosmetica Groep",
            address: "finance@haarcosmetica.nl",
          },
        },
        body: {
          contentType: "html",
          content: "<p>Hierbij de maandfactuur</p>",
        },
        receivedDateTime: "2026-11-22T08:15:00Z",
      };

      const result = parseGraphMessage(rawMsg);

      expect(result.providerMessageId).toBe("graph-msg-1");
      expect(result.subject).toBe("Wabi-Sabi Factuur November");
      expect(result.sender).toBe("Haarcosmetica Groep <finance@haarcosmetica.nl>");
      expect(result.body).toBe("<p>Hierbij de maandfactuur</p>");
      expect(result.receivedDate).toBe("2026-11-22T08:15:00.000Z");
      expect(result.hasPdf).toBe(false);
      expect(result.attachmentName).toBeNull();
    });

    it("detects PDF attachment in Microsoft Graph attachments array", () => {
      const rawMsg = {
        id: "graph-msg-2",
        subject: "Factuur Keune",
        from: {
          emailAddress: {
            address: "noreply@keune.com",
          },
        },
        receivedDateTime: "2026-11-24T14:00:00Z",
      };

      const attachments = [
        {
          id: "att-graph-1",
          name: "logo.png",
          contentType: "image/png",
        },
        {
          id: "att-graph-2",
          name: "Keune_Factuur_2026_99.pdf",
          contentType: "application/pdf",
        },
      ];

      const result = parseGraphMessage(rawMsg, attachments);

      expect(result.sender).toBe("noreply@keune.com");
      expect(result.hasPdf).toBe(true);
      expect(result.attachmentName).toBe("Keune_Factuur_2026_99.pdf");
    });
  });

  describe("fetchGmailMessages", () => {
    it("fetches message list and full details with Authorization bearer header", async () => {
      const mockFetch = vi
        .fn()
        // 1. list call
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            messages: [{ id: "gmail-101" }, { id: "gmail-102" }],
          }),
        })
        // 2. detail call for 101
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            id: "gmail-101",
            payload: {
              headers: [{ name: "Subject", value: "Factuur 101" }],
              parts: [],
            },
          }),
        })
        // 3. detail call for 102
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            id: "gmail-102",
            payload: {
              headers: [{ name: "Subject", value: "Factuur 102" }],
              parts: [],
            },
          }),
        });

      const messages = await fetchGmailMessages("fake-token-123", {
        fetchFn: mockFetch as any,
        since: "2026-11-01T00:00:00Z",
      });

      expect(messages).toHaveLength(2);
      expect(messages[0].subject).toBe("Factuur 101");
      expect(messages[1].subject).toBe("Factuur 102");

      // Verify list URL had q=after:... query
      const firstCallUrl = mockFetch.mock.calls[0][0];
      expect(firstCallUrl).toContain("q=after%3A");
      expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe(
        "Bearer fake-token-123"
      );
    });

    it("returns empty array when no messages are returned", async () => {
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({ messages: [] }),
      });

      const messages = await fetchGmailMessages("fake-token", {
        fetchFn: mockFetch as any,
      });

      expect(messages).toEqual([]);
    });

    it("throws MailboxFetchError on HTTP error", async () => {
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: async () => "Insufficient Permission",
      });

      await expect(
        fetchGmailMessages("bad-token", { fetchFn: mockFetch as any })
      ).rejects.toThrowError(MailboxFetchError);
    });
  });

  describe("fetchOutlookMessages", () => {
    it("fetches Graph messages and fetches attachments for messages with hasAttachments=true", async () => {
      const mockFetch = vi
        .fn()
        // 1. messages call
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            value: [
              {
                id: "ms-1",
                subject: "Factuur Zonder Bijlage",
                hasAttachments: false,
              },
              {
                id: "ms-2",
                subject: "Factuur Met PDF",
                hasAttachments: true,
              },
            ],
          }),
        })
        // 2. attachments call for ms-2
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            value: [
              {
                id: "att-1",
                name: "invoice.pdf",
                contentType: "application/pdf",
              },
            ],
          }),
        });

      const messages = await fetchOutlookMessages("fake-ms-token", {
        fetchFn: mockFetch as any,
      });

      expect(messages).toHaveLength(2);
      expect(messages[0].hasPdf).toBe(false);
      expect(messages[1].hasPdf).toBe(true);
      expect(messages[1].attachmentName).toBe("invoice.pdf");
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("throws MailboxFetchError on Graph API failure", async () => {
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () => "InvalidAuthenticationToken",
      });

      await expect(
        fetchOutlookMessages("expired-token", { fetchFn: mockFetch as any })
      ).rejects.toThrowError(MailboxFetchError);
    });
  });

  describe("fetchEmailsForConnection", () => {
    const mockConnection: EmailConnectionRow = {
      id: "conn-123",
      user_id: "user-456",
      email_address: "salon@gmail.com",
      email_provider: "gmail",
      is_active: true,
      provider_auth_token: "encrypted-token",
      provider_refresh_token: "encrypted-refresh-token",
      token_expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      provider_auth_token_last_refresh: new Date().toISOString(),
      mailbox_last_sync: "2026-11-20T10:00:00Z",
    };

    it("skips and returns 0 emails when connection is_active is false", async () => {
      const inactiveConn: EmailConnectionRow = {
        ...mockConnection,
        is_active: false,
      };

      const result = await fetchEmailsForConnection(inactiveConn);

      expect(result.emailsFetched).toBe(0);
      expect(result.newEmailsSaved).toBe(0);
      expect(result.error).toBe("Connectie is inactief");
    });

    it("fetches, deduplicates against existing records, inserts new emails and updates mailbox_last_sync", async () => {
      // Mock getValidAccessToken
      vi.spyOn(tokensModule, "getValidAccessToken").mockResolvedValue({
        accessToken: "valid-gmail-token",
        refreshed: false,
        expiresAt: null,
      });

      // Mock fetch for Gmail API
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            messages: [{ id: "m-new" }, { id: "m-existing" }],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            id: "m-new",
            payload: {
              headers: [
                { name: "Subject", value: "Nieuwe Factuur Scharen" },
                { name: "From", value: "leverancier@tools.nl" },
              ],
              parts: [
                {
                  mimeType: "application/pdf",
                  filename: "factuur_scharen.pdf",
                  body: {},
                },
              ],
            },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            id: "m-existing",
            payload: {
              headers: [{ name: "Subject", value: "Reeds bekende mail" }],
              parts: [],
            },
          }),
        });

      // Mock Supabase
      const mockIn = vi.fn().mockResolvedValue({
        data: [{ provider_message_id: "m-existing" }], // m-existing already in DB
        error: null,
      });
      const mockEq = vi.fn().mockReturnValue({ in: mockIn });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });

      const mockInsertSelect = vi.fn().mockResolvedValue({
        data: [
          {
            id: "email-row-1",
            emailbox_id: "conn-123",
            provider_message_id: "m-new",
            subject: "Nieuwe Factuur Scharen",
            body: null,
            sender: "leverancier@tools.nl",
            pdf_flag: true,
            received_date: new Date().toISOString(),
            attachment_path: "factuur_scharen.pdf",
            forward_status: "pending",
            forwarded_at: null,
          },
        ],
        error: null,
      });
      const mockInsert = vi.fn().mockReturnValue({
        select: mockInsertSelect,
      });

      const mockUpdateEq = vi.fn().mockResolvedValue({ error: null });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockUpdateEq });

      const mockSupabase: any = {
        from: vi.fn((table: string) => {
          if (table === "email") {
            return {
              select: mockSelect,
              insert: mockInsert,
            };
          }
          if (table === "emailconnection") {
            return {
              update: mockUpdate,
            };
          }
          return {};
        }),
      };

      const result = await fetchEmailsForConnection(mockConnection, {
        supabase: mockSupabase,
        fetchFn: mockFetch as any,
      });

      expect(result.emailsFetched).toBe(2);
      expect(result.newEmailsSaved).toBe(1);
      expect(result.savedEmails).toHaveLength(1);
      expect(result.savedEmails[0].provider_message_id).toBe("m-new");
      expect(result.savedEmails[0].pdf_flag).toBe(true);

      // Verify insert was called with m-new only
      expect(mockInsert).toHaveBeenCalledTimes(1);
      const insertedRows = mockInsert.mock.calls[0][0];
      expect(insertedRows).toHaveLength(1);
      expect(insertedRows[0].provider_message_id).toBe("m-new");
      expect(insertedRows[0].forward_status).toBe("pending");

      // Verify mailbox_last_sync updated on emailconnection
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          mailbox_last_sync: expect.any(String),
        })
      );
      expect(mockUpdateEq).toHaveBeenCalledWith("id", "conn-123");
    });

    it("throws MailboxFetchError when getValidAccessToken fails", async () => {
      vi.spyOn(tokensModule, "getValidAccessToken").mockRejectedValue(
        new tokensModule.TokenRefreshError("Invalid grant", {
          code: "invalid_grant",
          isRevoked: true,
        })
      );

      const mockSupabase: any = {
        from: vi.fn(),
      };

      await expect(
        fetchEmailsForConnection(mockConnection, { supabase: mockSupabase })
      ).rejects.toThrowError(MailboxFetchError);
    });
  });

  describe("syncAllActiveMailboxes", () => {
    it("fetches and syncs all active mailboxes and aggregates summary", async () => {
      const activeConns: EmailConnectionRow[] = [
        {
          id: "conn-1",
          user_id: "u-1",
          email_address: "salon1@gmail.com",
          email_provider: "gmail",
          is_active: true,
          provider_auth_token: "t1",
          provider_refresh_token: "r1",
          token_expires_at: null,
          provider_auth_token_last_refresh: null,
          mailbox_last_sync: null,
        },
        {
          id: "conn-2",
          user_id: "u-2",
          email_address: "salon2@outlook.com",
          email_provider: "outlook",
          is_active: true,
          provider_auth_token: "t2",
          provider_refresh_token: "r2",
          token_expires_at: null,
          provider_auth_token_last_refresh: null,
          mailbox_last_sync: null,
        },
      ];

      vi.spyOn(tokensModule, "getValidAccessToken").mockResolvedValue({
        accessToken: "valid-token",
        refreshed: false,
        expiresAt: null,
      });

      const mockSupabase: any = {
        from: vi.fn((table: string) => {
          if (table === "emailconnection") {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({
                  data: activeConns,
                  error: null,
                }),
              }),
              update: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({ error: null }),
              }),
            };
          }
          if (table === "email") {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  in: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
              insert: vi.fn().mockReturnValue({
                select: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: "e-mock",
                      emailbox_id: "conn-mock",
                      provider_message_id: "msg-1",
                      forward_status: "pending",
                    },
                  ],
                  error: null,
                }),
              }),
            };
          }
          return {};
        }),
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          messages: [{ id: "gmail-single" }],
          value: [{ id: "outlook-single", subject: "Invoice" }],
          payload: { headers: [{ name: "Subject", value: "Gmail Invoice" }] },
        }),
      });

      const summary = await syncAllActiveMailboxes({
        supabase: mockSupabase,
        fetchFn: mockFetch as any,
      });

      expect(summary.totalConnections).toBe(2);
      expect(summary.synced).toBe(2);
      expect(summary.failed).toBe(0);
      expect(summary.totalNewEmails).toBeGreaterThanOrEqual(2);
      expect(summary.results).toHaveLength(2);
      expect(summary.errors).toHaveLength(0);
    });
  });
});
