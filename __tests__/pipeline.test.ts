import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { runMasterSyncPipeline } from "@/lib/pipeline";
import { extractMasterCronOptions } from "@/lib/cron";
import { GET, POST } from "@/app/api/cron/run-all/route";
import * as mailModule from "@/lib/mail";
import * as classifyModule from "@/lib/classification";
import * as forwardModule from "@/lib/forwarding";

// Mock de afhankelijke modules
vi.mock("@/lib/mail", () => ({
  syncAllActiveMailboxes: vi.fn(),
}));

vi.mock("@/lib/classification", () => ({
  classifyUnclassifiedEmails: vi.fn(),
}));

vi.mock("@/lib/forwarding", () => ({
  forwardPendingInvoices: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({})),
}));

describe("Master Sync Pipeline (Stap 6)", () => {
  const originalEnv = process.env;
  const TEST_SECRET = "super-secret-test-pipeline-key-12345";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv, CRON_SECRET: TEST_SECRET };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("runMasterSyncPipeline", () => {
    const mockSyncSummary: mailModule.SyncAllMailboxesSummary = {
      totalConnections: 2,
      synced: 2,
      failed: 0,
      totalNewEmails: 5,
      results: [],
      errors: [],
    };

    const mockClassifySummary: classifyModule.BatchClassificationSummary = {
      totalFound: 5,
      classified: 5,
      invoices: 3,
      notInvoices: 2,
      unsure: 0,
      failed: 0,
      errors: [],
    };

    const mockForwardSummary: forwardModule.BatchForwardSummary = {
      totalFound: 3,
      forwarded: 3,
      failed: 0,
      skipped: 0,
      results: [],
      errors: [],
    };

    it("runs all 3 steps successfully in sequence and aggregates totals", async () => {
      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(mockSyncSummary);
      vi.mocked(classifyModule.classifyUnclassifiedEmails).mockResolvedValueOnce(mockClassifySummary);
      vi.mocked(forwardModule.forwardPendingInvoices).mockResolvedValueOnce(mockForwardSummary);

      const result = await runMasterSyncPipeline();

      expect(result.success).toBe(true);
      expect(result.stoppedEarly).toBe(false);
      expect(result.steps.sync.executed).toBe(true);
      expect(result.steps.sync.success).toBe(true);
      expect(result.steps.classify.executed).toBe(true);
      expect(result.steps.classify.success).toBe(true);
      expect(result.steps.forward.executed).toBe(true);
      expect(result.steps.forward.success).toBe(true);

      expect(result.totals.mailboxesSynced).toBe(2);
      expect(result.totals.mailboxesFailed).toBe(0);
      expect(result.totals.newEmails).toBe(5);
      expect(result.totals.classified).toBe(5);
      expect(result.totals.invoicesFound).toBe(3);
      expect(result.totals.notInvoicesFound).toBe(2);
      expect(result.totals.unsureFound).toBe(0);
      expect(result.totals.forwarded).toBe(3);
      expect(result.totals.forwardFailed).toBe(0);
      expect(result.totals.errorsCount).toBe(0);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it("respects step skipping controls", async () => {
      vi.mocked(classifyModule.classifyUnclassifiedEmails).mockResolvedValueOnce(mockClassifySummary);

      const result = await runMasterSyncPipeline({
        steps: {
          sync: false,
          classify: true,
          forward: false,
        },
      });

      expect(mailModule.syncAllActiveMailboxes).not.toHaveBeenCalled();
      expect(classifyModule.classifyUnclassifiedEmails).toHaveBeenCalled();
      expect(forwardModule.forwardPendingInvoices).not.toHaveBeenCalled();

      expect(result.steps.sync.executed).toBe(false);
      expect(result.steps.classify.executed).toBe(true);
      expect(result.steps.forward.executed).toBe(false);
      expect(result.success).toBe(true);
    });

    it("continues to subsequent steps on error when stopOnError is false", async () => {
      const failingSyncSummary: mailModule.SyncAllMailboxesSummary = {
        totalConnections: 2,
        synced: 1,
        failed: 1,
        totalNewEmails: 2,
        results: [],
        errors: [
          {
            id: "conn-1",
            email: "info@wabisabi.nl",
            provider: "gmail",
            error: "Gmail auth error",
          },
        ],
      };

      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(failingSyncSummary);
      vi.mocked(classifyModule.classifyUnclassifiedEmails).mockResolvedValueOnce(mockClassifySummary);
      vi.mocked(forwardModule.forwardPendingInvoices).mockResolvedValueOnce(mockForwardSummary);

      const result = await runMasterSyncPipeline({ stopOnError: false });

      expect(result.success).toBe(false);
      expect(result.stoppedEarly).toBe(false);
      expect(result.steps.sync.success).toBe(false);
      expect(result.steps.sync.error).toContain("Gmail auth error");
      expect(result.steps.classify.executed).toBe(true);
      expect(result.steps.forward.executed).toBe(true);
      expect(result.totals.mailboxesFailed).toBe(1);
    });

    it("halts pipeline early on error when stopOnError is true", async () => {
      const failingSyncSummary: mailModule.SyncAllMailboxesSummary = {
        totalConnections: 1,
        synced: 0,
        failed: 1,
        totalNewEmails: 0,
        results: [],
        errors: [
          {
            id: "conn-2",
            email: "admin@wabisabi.nl",
            provider: "outlook",
            error: "Verbinding ongeldig",
          },
        ],
      };

      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(failingSyncSummary);

      const result = await runMasterSyncPipeline({ stopOnError: true });

      expect(result.success).toBe(false);
      expect(result.stoppedEarly).toBe(true);
      expect(result.steps.sync.executed).toBe(true);
      expect(result.steps.sync.success).toBe(false);
      expect(result.steps.classify.executed).toBe(false);
      expect(result.steps.forward.executed).toBe(false);
      expect(classifyModule.classifyUnclassifiedEmails).not.toHaveBeenCalled();
      expect(forwardModule.forwardPendingInvoices).not.toHaveBeenCalled();
    });

    it("catches thrown exceptions in any step and records them safely", async () => {
      vi.mocked(mailModule.syncAllActiveMailboxes).mockRejectedValueOnce(
        new Error("Database offline")
      );

      const result = await runMasterSyncPipeline({ stopOnError: false });

      expect(result.success).toBe(false);
      expect(result.steps.sync.executed).toBe(true);
      expect(result.steps.sync.success).toBe(false);
      expect(result.steps.sync.error).toBe("Database offline");
      expect(result.errors).toContain("Sync stap uitzondering: Database offline");
      // Omdat stopOnError false is, ging hij wel door naar classify en forward
      expect(result.steps.classify.executed).toBe(true);
    });

    it("passes custom options through to underlying modules", async () => {
      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce(mockSyncSummary);
      vi.mocked(classifyModule.classifyUnclassifiedEmails).mockResolvedValueOnce(mockClassifySummary);
      vi.mocked(forwardModule.forwardPendingInvoices).mockResolvedValueOnce(mockForwardSummary);

      const customMockClient = { name: "mock-supabase" } as any;

      await runMasterSyncPipeline({
        supabase: customMockClient,
        syncOptions: { maxResults: 15, bufferSeconds: 400, forceRefresh: true },
        classifyOptions: { limit: 10, enableLLM: false, forceLLM: false },
        forwardOptions: { limit: 8, forceGeneratedPdf: true, dryRun: true },
      });

      expect(mailModule.syncAllActiveMailboxes).toHaveBeenCalledWith(
        expect.objectContaining({
          maxResults: 15,
          bufferSeconds: 400,
          forceRefresh: true,
          supabase: customMockClient,
        })
      );

      expect(classifyModule.classifyUnclassifiedEmails).toHaveBeenCalledWith(
        expect.objectContaining({
          limit: 10,
          enableLLM: false,
          forceLLM: false,
          supabaseClient: customMockClient,
        })
      );

      expect(forwardModule.forwardPendingInvoices).toHaveBeenCalledWith(
        expect.objectContaining({
          limit: 8,
          forceGeneratedPdf: true,
          dryRun: true,
          supabase: customMockClient,
        })
      );
    });
  });

  describe("extractMasterCronOptions", () => {
    it("extracts options from URL query parameters", async () => {
      const req = new Request(
        "http://localhost:3000/api/cron/run-all?limit=12&maxResults=8&bufferSeconds=120&forceRefresh=true&classifyLimit=7&enableLLM=false&forceLLM=true&forwardLimit=5&forceGeneratedPdf=true&dryRun=true&skipSync=true&skipClassify=false&skipForward=1&stopOnError=true"
      );

      const options = await extractMasterCronOptions(req);

      expect(options.limit).toBe(12);
      expect(options.maxResults).toBe(8);
      expect(options.bufferSeconds).toBe(120);
      expect(options.forceRefresh).toBe(true);
      expect(options.classifyLimit).toBe(7);
      expect(options.enableLLM).toBe(false);
      expect(options.forceLLM).toBe(true);
      expect(options.forwardLimit).toBe(5);
      expect(options.forceGeneratedPdf).toBe(true);
      expect(options.dryRun).toBe(true);
      expect(options.skipSync).toBe(true);
      expect(options.skipClassify).toBe(false);
      expect(options.skipForward).toBe(true);
      expect(options.stopOnError).toBe(true);
    });

    it("extracts options from JSON POST body", async () => {
      const body = {
        limit: 20,
        maxResults: 10,
        bufferSeconds: 300,
        forceRefresh: false,
        classifyLimit: 15,
        enableLLM: true,
        forceLLM: false,
        forwardLimit: 10,
        forceGeneratedPdf: false,
        dryRun: false,
        stopOnError: true,
        steps: {
          sync: false,
          classify: true,
          forward: true,
        },
      };

      const req = new Request("http://localhost:3000/api/cron/run-all", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

      const options = await extractMasterCronOptions(req);

      expect(options.limit).toBe(20);
      expect(options.maxResults).toBe(10);
      expect(options.bufferSeconds).toBe(300);
      expect(options.forceRefresh).toBe(false);
      expect(options.stopOnError).toBe(true);
      expect(options.steps?.sync).toBe(false);
      expect(options.skipSync).toBe(true);
    });

    it("handles invalid or empty POST body without crashing", async () => {
      const req = new Request("http://localhost:3000/api/cron/run-all", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not-json",
      });

      const options = await extractMasterCronOptions(req);
      expect(options).toEqual({});
    });
  });

  describe("API Route /api/cron/run-all", () => {
    it("returns 500 when CRON_SECRET is not configured", async () => {
      delete process.env.CRON_SECRET;

      const req = new NextRequest("http://localhost:3000/api/cron/run-all", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });

      const res = await GET(req);
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toContain("CRON_SECRET is niet ingesteld");
    });

    it("returns 401 when request is unauthorized", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/run-all", {
        headers: { authorization: "Bearer wrong-secret" },
      });

      const res = await GET(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toContain("Niet geautoriseerd");
    });

    it("returns 200 and triggers pipeline via GET with Bearer token", async () => {
      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce({
        totalConnections: 1,
        synced: 1,
        failed: 0,
        totalNewEmails: 2,
        results: [],
        errors: [],
      });
      vi.mocked(classifyModule.classifyUnclassifiedEmails).mockResolvedValueOnce({
        totalFound: 2,
        classified: 2,
        invoices: 1,
        notInvoices: 1,
        unsure: 0,
        failed: 0,
        errors: [],
      });
      vi.mocked(forwardModule.forwardPendingInvoices).mockResolvedValueOnce({
        totalFound: 1,
        forwarded: 1,
        failed: 0,
        skipped: 0,
        results: [],
        errors: [],
      });

      const req = new NextRequest("http://localhost:3000/api/cron/run-all", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });

      const res = await GET(req);
      expect(res.status).toBe(200);
      const json = await res.json();

      expect(json.success).toBe(true);
      expect(json.summary.totals.mailboxesSynced).toBe(1);
      expect(json.summary.totals.newEmails).toBe(2);
      expect(json.summary.totals.invoicesFound).toBe(1);
      expect(json.summary.totals.forwarded).toBe(1);
    });

    it("returns 200 and triggers pipeline via POST with JSON body and custom header", async () => {
      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce({
        totalConnections: 1,
        synced: 1,
        failed: 0,
        totalNewEmails: 0,
        results: [],
        errors: [],
      });
      vi.mocked(classifyModule.classifyUnclassifiedEmails).mockResolvedValueOnce({
        totalFound: 0,
        classified: 0,
        invoices: 0,
        notInvoices: 0,
        unsure: 0,
        failed: 0,
        errors: [],
      });
      vi.mocked(forwardModule.forwardPendingInvoices).mockResolvedValueOnce({
        totalFound: 0,
        forwarded: 0,
        failed: 0,
        skipped: 0,
        results: [],
        errors: [],
      });

      const req = new NextRequest("http://localhost:3000/api/cron/run-all", {
        method: "POST",
        headers: {
          "x-cron-secret": TEST_SECRET,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          limit: 10,
          stopOnError: true,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();

      expect(json.success).toBe(true);
      expect(json.summary.steps.sync.executed).toBe(true);
      expect(json.summary.steps.classify.executed).toBe(true);
      expect(json.summary.steps.forward.executed).toBe(true);
    });

    it("authenticates via query parameter (?secret=...)", async () => {
      vi.mocked(mailModule.syncAllActiveMailboxes).mockResolvedValueOnce({
        totalConnections: 0,
        synced: 0,
        failed: 0,
        totalNewEmails: 0,
        results: [],
        errors: [],
      });
      vi.mocked(classifyModule.classifyUnclassifiedEmails).mockResolvedValueOnce({
        totalFound: 0,
        classified: 0,
        invoices: 0,
        notInvoices: 0,
        unsure: 0,
        failed: 0,
        errors: [],
      });
      vi.mocked(forwardModule.forwardPendingInvoices).mockResolvedValueOnce({
        totalFound: 0,
        forwarded: 0,
        failed: 0,
        skipped: 0,
        results: [],
        errors: [],
      });

      const req = new NextRequest(
        `http://localhost:3000/api/cron/run-all?secret=${TEST_SECRET}`
      );

      const res = await GET(req);
      expect(res.status).toBe(200);
    });
  });
});
