import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { verifyCronSecret, extractCronOptions } from "@/lib/cron";
import { GET, POST } from "@/app/api/cron/sync-mailboxes/route";
import * as mailModule from "@/lib/mail";

// Mock de syncAllActiveMailboxes functie uit @/lib/mail
vi.mock("@/lib/mail", () => ({
  syncAllActiveMailboxes: vi.fn(),
}));

describe("lib/cron.ts - verifyCronSecret & extractCronOptions", () => {
  const TEST_SECRET = "kamiflow_super_secret_cron_key_12345";

  describe("verifyCronSecret", () => {
    it("returns false if expectedSecret / CRON_SECRET is missing or empty", () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });

      expect(verifyCronSecret(req, "")).toBe(false);
      expect(verifyCronSecret(req, undefined)).toBe(false);
    });

    it("authorizes request via Authorization header with Bearer token", () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(true);
    });

    it("handles case-insensitive bearer prefix and whitespace", () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { authorization: `bearer   ${TEST_SECRET}  ` },
      });
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(true);
    });

    it("authorizes request via x-cron-secret header", () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { "x-cron-secret": TEST_SECRET },
      });
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(true);
    });

    it("authorizes request via ?secret= query parameter", () => {
      const req = new NextRequest(
        `http://localhost:3000/api/cron/sync-mailboxes?secret=${encodeURIComponent(TEST_SECRET)}`
      );
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(true);
    });

    it("authorizes request via ?key= query parameter", () => {
      const req = new NextRequest(
        `http://localhost:3000/api/cron/sync-mailboxes?key=${encodeURIComponent(TEST_SECRET)}`
      );
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(true);
    });

    it("rejects request if secret is incorrect", () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { authorization: "Bearer wrong_secret_here_12345" },
      });
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(false);
    });

    it("rejects request if secret length differs", () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { authorization: "Bearer short" },
      });
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(false);
    });

    it("rejects request if no credentials are provided", () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes");
      expect(verifyCronSecret(req, TEST_SECRET)).toBe(false);
    });

    it("reads from process.env.CRON_SECRET when expectedSecret argument is omitted", () => {
      const originalEnv = process.env.CRON_SECRET;
      process.env.CRON_SECRET = TEST_SECRET;
      try {
        const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
          headers: { authorization: `Bearer ${TEST_SECRET}` },
        });
        expect(verifyCronSecret(req)).toBe(true);
      } finally {
        process.env.CRON_SECRET = originalEnv;
      }
    });
  });

  describe("extractCronOptions", () => {
    it("extracts options from query parameters", async () => {
      const req = new NextRequest(
        "http://localhost:3000/api/cron/sync-mailboxes?maxResults=25&bufferSeconds=600&forceRefresh=true"
      );
      const options = await extractCronOptions(req);
      expect(options).toEqual({
        maxResults: 25,
        bufferSeconds: 600,
        forceRefresh: true,
      });
    });

    it("extracts options from JSON body in POST requests", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          maxResults: 50,
          bufferSeconds: 300,
          forceRefresh: true,
        }),
      });
      const options = await extractCronOptions(req);
      expect(options).toEqual({
        maxResults: 50,
        bufferSeconds: 300,
        forceRefresh: true,
      });
    });

    it("merges query and body options with body taking precedence", async () => {
      const req = new NextRequest(
        "http://localhost:3000/api/cron/sync-mailboxes?maxResults=10&bufferSeconds=120",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            maxResults: 30,
            forceRefresh: true,
          }),
        }
      );
      const options = await extractCronOptions(req);
      expect(options).toEqual({
        maxResults: 30,
        bufferSeconds: 120,
        forceRefresh: true,
      });
    });

    it("handles non-JSON or invalid body gracefully", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "not json",
      });
      const options = await extractCronOptions(req);
      expect(options).toEqual({});
    });
  });
});

describe("Route: /api/cron/sync-mailboxes", () => {
  const TEST_SECRET = "kamiflow_cron_test_secret_abc123";
  const originalEnv = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    process.env.CRON_SECRET = originalEnv;
  });

  describe("GET /api/cron/sync-mailboxes", () => {
    it("returns 500 when CRON_SECRET is not configured on the server", async () => {
      delete process.env.CRON_SECRET;

      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });

      const res = await GET(req);
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toContain("CRON_SECRET");
    });

    it("returns 401 when Authorization header is missing", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes");
      const res = await GET(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toContain("Niet geautoriseerd");
    });

    it("returns 401 when Authorization header has invalid secret", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { authorization: "Bearer invalid_secret_token" },
      });
      const res = await GET(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.success).toBe(false);
    });

    it("returns 200 and calls syncAllActiveMailboxes when authorized with Bearer token", async () => {
      const mockSummary: mailModule.SyncAllMailboxesSummary = {
        totalConnections: 2,
        synced: 2,
        failed: 0,
        totalNewEmails: 3,
        results: [
          {
            connectionId: "conn-1",
            emailAddress: "salon@gmail.com",
            provider: "gmail",
            emailsFetched: 10,
            newEmailsSaved: 2,
            savedEmails: [],
            lastSync: "2026-11-25T12:00:00.000Z",
          },
          {
            connectionId: "conn-2",
            emailAddress: "info@outlook.com",
            provider: "outlook",
            emailsFetched: 5,
            newEmailsSaved: 1,
            savedEmails: [],
            lastSync: "2026-11-25T12:00:00.000Z",
          },
        ],
        errors: [],
      };

      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(mockSummary);

      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes?maxResults=15", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });

      const res = await GET(req);
      expect(res.status).toBe(200);
      const json = await res.json();

      expect(json.success).toBe(true);
      expect(json.summary).toEqual(mockSummary);
      expect(json.timestamp).toBeDefined();

      expect(mailModule.syncAllActiveMailboxes).toHaveBeenCalledWith({
        maxResults: 15,
      });
    });

    it("returns 200 with success: false when one or more mailboxes fail", async () => {
      const mockSummary: mailModule.SyncAllMailboxesSummary = {
        totalConnections: 2,
        synced: 1,
        failed: 1,
        totalNewEmails: 1,
        results: [],
        errors: [
          {
            id: "conn-fail",
            email: "error@gmail.com",
            provider: "gmail",
            error: "Invalid OAuth token",
          },
        ],
      };

      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(mockSummary);

      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        headers: { "x-cron-secret": TEST_SECRET },
      });

      const res = await GET(req);
      expect(res.status).toBe(200);
      const json = await res.json();

      expect(json.success).toBe(false);
      expect(json.summary.failed).toBe(1);
      expect(json.summary.errors.length).toBe(1);
    });

    it("returns 500 when syncAllActiveMailboxes throws an unhandled error", async () => {
      vi.mocked(mailModule.syncAllActiveMailboxes).mockRejectedValueOnce(
        new Error("Database connection timeout")
      );

      const req = new NextRequest(
        `http://localhost:3000/api/cron/sync-mailboxes?secret=${TEST_SECRET}`
      );

      const res = await GET(req);
      expect(res.status).toBe(500);
      const json = await res.json();

      expect(json.success).toBe(false);
      expect(json.error).toContain("Synchronisatie van mailboxen mislukt");
      expect(json.message).toContain("Database connection timeout");
    });
  });

  describe("POST /api/cron/sync-mailboxes", () => {
    it("returns 401 when unauthorized", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        method: "POST",
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.success).toBe(false);
    });

    it("parses POST body options and triggers synchronization", async () => {
      const mockSummary: mailModule.SyncAllMailboxesSummary = {
        totalConnections: 1,
        synced: 1,
        failed: 0,
        totalNewEmails: 0,
        results: [],
        errors: [],
      };

      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(mockSummary);

      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TEST_SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          maxResults: 20,
          forceRefresh: true,
          bufferSeconds: 600,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();

      expect(json.success).toBe(true);
      expect(mailModule.syncAllActiveMailboxes).toHaveBeenCalledWith({
        maxResults: 20,
        forceRefresh: true,
        bufferSeconds: 600,
      });
    });

    it("handles empty POST body without crashing", async () => {
      const mockSummary: mailModule.SyncAllMailboxesSummary = {
        totalConnections: 0,
        synced: 0,
        failed: 0,
        totalNewEmails: 0,
        results: [],
        errors: [],
      };

      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(mockSummary);

      const req = new NextRequest("http://localhost:3000/api/cron/sync-mailboxes", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TEST_SECRET}`,
        },
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mailModule.syncAllActiveMailboxes).toHaveBeenCalledWith({});
    });
  });
});
