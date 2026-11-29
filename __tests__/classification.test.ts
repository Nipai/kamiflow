import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  classifyWithHeuristics,
  classifyWithLLM,
  extractJsonFromResponse,
  classifyEmailContent,
  classifyEmailRecord,
  classifyUnclassifiedEmails,
  UnifiedClassificationResult,
} from "@/lib/classification";
import { extractClassifyCronOptions } from "@/lib/cron";
import { GET, POST } from "@/app/api/cron/classify-emails/route";
import * as classificationModule from "@/lib/classification";
import { EmailRow } from "@/lib/database.types";

describe("Heuristic Classification Engine (classifyWithHeuristics)", () => {
  it("classifies Davines invoice with PDF as 'invoice' with high confidence", () => {
    const result = classifyWithHeuristics({
      sender: "Davines Nederland B.V. <facturatie@davines.nl>",
      subject: "Factuur 2026-8812 - Uw bestelling Oi Shampoo & Conditioner",
      body: "Beste Emma, hierbij ontvang je de factuur behorende bij bestelling #9812 van Oi Shampoo en Conditioner.",
      pdf_flag: true,
    });

    expect(result.verdict).toBe("invoice");
    expect(result.confidence).toBeGreaterThanOrEqual(0.95);
    expect(result.source).toBe("wordlist");
    expect(result.model_version).toBe("heuristics-v1.0");
    expect(result.matchedKeywords).toContain("merk:davines");
    expect(result.matchedKeywords).toContain("onderwerp:factuur");
    expect(result.matchedKeywords).toContain("pdf_bijlage");
  });

  it("classifies Keune color order with PDF as 'invoice'", () => {
    const result = classifyWithHeuristics({
      sender: "Keune Haircosmetics <orders@keune.com>",
      subject: "Verzendbevestiging & Factuur #99301 Tinta Color",
      body: "Hartelijk dank voor je bestelling van Tinta Color tinten. Factuur bijgevoegd als PDF.",
      pdf_flag: true,
    });

    expect(result.verdict).toBe("invoice");
    expect(result.confidence).toBeGreaterThanOrEqual(0.92);
    expect(result.matchedKeywords).toContain("merk:keune");
  });

  it("classifies pin transaction overview without PDF as 'invoice'", () => {
    const result = classifyWithHeuristics({
      sender: "Zettle by PayPal <transacties@zettle.com>",
      subject: "Maandoverzicht pin-transactiekosten oktober 2026",
      body: "Uw maandelijks afschrift van transactiekosten en btw staat hieronder uitgeschreven.",
      pdf_flag: false,
    });

    expect(result.verdict).toBe("invoice");
    expect(result.confidence).toBeGreaterThanOrEqual(0.85);
    expect(result.matchedKeywords).toContain("merk:zettle");
  });

  it("classifies marketing newsletter with discounts and unsubscribe as 'not_invoice'", () => {
    const result = classifyWithHeuristics({
      sender: "Haar Trends & Inspiratie <nieuwsbrief@trendhaarmode.nl>",
      subject: "Black Friday Sale: Tot 40% korting op alle stylingtools!",
      body: "Bekijk de nieuwste aanbiedingen online. Klik hier om te shoppen. Uitschrijven of afmelden kan via deze link.",
      pdf_flag: false,
    });

    expect(result.verdict).toBe("not_invoice");
    expect(result.confidence).toBeGreaterThanOrEqual(0.8);
    expect(result.score).toBeLessThanOrEqual(-3);
  });

  it("classifies account password reset notification as 'not_invoice'", () => {
    const result = classifyWithHeuristics({
      sender: "Support Team <noreply@salonplatform.com>",
      subject: "Wachtwoord herstellen voor uw account",
      body: "Er is een verzoek ingediend om uw wachtwoord opnieuw in te stellen. Verificatiecode: 481920. Nieuwe login gedetecteerd.",
      pdf_flag: false,
    });

    expect(result.verdict).toBe("not_invoice");
    expect(result.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it("returns 'unsure' for vague or ambiguous emails without clear signals", () => {
    const result = classifyWithHeuristics({
      sender: "Collega Kapper <jan@haarlemkappers.nl>",
      subject: "Vraagje over het evenement van volgende week",
      body: "Hoi Emma, ga jij maandag ook naar die bijeenkomst in Utrecht? Laat maar even weten!",
      pdf_flag: false,
    });

    expect(result.verdict).toBe("unsure");
    expect(result.confidence).toBe(0.55);
  });

  it("handles null, undefined or empty fields safely", () => {
    const result = classifyWithHeuristics({
      sender: null,
      subject: null,
      body: null,
      pdf_flag: false,
    });

    expect(result.verdict).toBe("unsure");
    expect(result.score).toBe(0);
  });
});

describe("LLM Classification & JSON Extraction", () => {
  describe("extractJsonFromResponse", () => {
    it("extracts pure JSON string", () => {
      const json = extractJsonFromResponse('{"verdict": "invoice", "confidence": 0.95}');
      expect(json).toEqual({ verdict: "invoice", confidence: 0.95 });
    });

    it("extracts JSON wrapped in markdown code fence", () => {
      const raw = "Hier is de analyse:\n```json\n{\"verdict\": \"not_invoice\", \"confidence\": 0.88, \"reason\": \"Nieuwsbrief\"}\n```\nMet vriendelijke groet.";
      const json = extractJsonFromResponse(raw);
      expect(json).toEqual({
        verdict: "not_invoice",
        confidence: 0.88,
        reason: "Nieuwsbrief",
      });
    });

    it("extracts JSON with surrounding plain text", () => {
      const raw = "Resultaat: {\"verdict\": \"unsure\", \"confidence\": 0.5, \"reason\": \"Geen details\"} einde.";
      const json = extractJsonFromResponse(raw);
      expect(json.verdict).toBe("unsure");
    });
  });

  describe("classifyWithLLM", () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
      vi.restoreAllMocks();
    });

    it("calls Ollama /api/chat and parses successful JSON response", async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          message: {
            content: JSON.stringify({
              verdict: "invoice",
              confidence: 0.94,
              reason: "Duidelijke factuur van kappersleverancier",
            }),
          },
        }),
      });

      const result = await classifyWithLLM({
        sender: "Wella Professionals",
        subject: "Factuur levering verf",
        body: "Factuurnummer 2026-1029",
        pdf_flag: true,
      });

      expect(result.verdict).toBe("invoice");
      expect(result.confidence).toBe(0.94);
      expect(result.source).toBe("llm");
      expect(result.reason).toBe("Duidelijke factuur van kappersleverancier");
      expect(global.fetch).toHaveBeenCalledWith(
        "http://127.0.0.1:11434/api/chat",
        expect.objectContaining({ method: "POST" })
      );
    });

    it("calls OpenAI chat completion when openAiApiKey is provided", async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdict: "not_invoice",
                  confidence: 0.91,
                  reason: "Marketing aanbieding",
                }),
              },
            },
          ],
        }),
      });

      const result = await classifyWithLLM(
        {
          sender: "Kappersgroothandel",
          subject: "Actie van de week",
        },
        {
          openAiApiKey: "sk-test-mock-key",
          openAiBaseUrl: "https://api.openai.test/v1",
        }
      );

      expect(result.verdict).toBe("not_invoice");
      expect(result.confidence).toBe(0.91);
      expect(global.fetch).toHaveBeenCalledWith(
        "https://api.openai.test/v1/chat/completions",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer sk-test-mock-key",
          }),
        })
      );
    });

    it("gracefully returns 'unsure' fallback when fetch fails or times out without crashing", async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error("Network connection refused"));

      const result = await classifyWithLLM({
        sender: "Unknown",
        subject: "Test",
      });

      expect(result.verdict).toBe("unsure");
      expect(result.confidence).toBe(0.5);
      expect(result.reason).toContain("LLM-fallback niet beschikbaar");
    });
  });
});

describe("Unified Classification Engine (classifyEmailContent)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("fast-path: skips LLM call when heuristic gives a definitive 'invoice'", async () => {
    global.fetch = vi.fn();

    const result = await classifyEmailContent({
      sender: "Keune Haircosmetics",
      subject: "Factuur #49281 shampoo",
      pdf_flag: true,
    });

    expect(result.verdict).toBe("invoice");
    expect(result.source).toBe("wordlist");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("fast-path: skips LLM call when heuristic gives a definitive 'not_invoice'", async () => {
    global.fetch = vi.fn();

    const result = await classifyEmailContent({
      sender: "Nieuwsbrief Marketing",
      subject: "Black Friday kortingscode: 50% korting! Uitschrijven",
      body: "Klik hier om af te melden voor de nieuwsbrief.",
      pdf_flag: false,
    });

    expect(result.verdict).toBe("not_invoice");
    expect(result.source).toBe("wordlist");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("fallback path: invokes LLM when heuristic is 'unsure'", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        message: {
          content: JSON.stringify({
            verdict: "invoice",
            confidence: 0.89,
            reason: "LLM herkent bon voor haarverf",
          }),
        },
      }),
    });

    const result = await classifyEmailContent({
      sender: "Vage Afzender",
      subject: "Bevestiging en documenten",
      body: "Hierbij de stukken.",
      pdf_flag: false,
    });

    expect(result.verdict).toBe("invoice");
    expect(result.source).toBe("llm");
    expect(result.confidence).toBe(0.89);
    expect(global.fetch).toHaveBeenCalled();
  });

  it("does not call LLM when enableLLM is false even if heuristic is 'unsure'", async () => {
    global.fetch = vi.fn();

    const result = await classifyEmailContent(
      {
        sender: "Vage Afzender",
        subject: "Bevestiging en documenten",
      },
      { enableLLM: false }
    );

    expect(result.verdict).toBe("unsure");
    expect(result.source).toBe("wordlist");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("calls LLM directly when forceLLM is true", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        message: {
          content: JSON.stringify({
            verdict: "invoice",
            confidence: 0.99,
            reason: "Geforceerde LLM herkenning",
          }),
        },
      }),
    });

    const result = await classifyEmailContent(
      {
        sender: "Keune",
        subject: "Factuur #1",
        pdf_flag: true,
      },
      { forceLLM: true }
    );

    expect(result.source).toBe("llm");
    expect(global.fetch).toHaveBeenCalled();
  });
});

describe("Database Record & Batch Classification", () => {
  it("classifyEmailRecord saves classification row and updates email forward_status to 'skipped' on not_invoice", async () => {
    const insertedClassification: any[] = [];
    const updatedEmails: any[] = [];

    const mockSupabase: any = {
      from: vi.fn((table: string) => {
        if (table === "classification") {
          return {
            insert: vi.fn((data: any) => {
              insertedClassification.push(data);
              return {
                select: vi.fn(() => ({
                  single: vi.fn().mockResolvedValue({
                    data: { id: "cls_new_1", ...data },
                    error: null,
                  }),
                })),
              };
            }),
          };
        }
        if (table === "email") {
          return {
            update: vi.fn((data: any) => {
              updatedEmails.push(data);
              return {
                eq: vi.fn().mockResolvedValue({ data: null, error: null }),
              };
            }),
          };
        }
        return {};
      }),
    };

    const mockEmail: EmailRow = {
      id: "email-test-marketing",
      emailbox_id: "conn-1",
      provider_message_id: "msg-mkt-1",
      subject: "Nieuwsbrief aanbieding - 20% kortingscode! Afmelden",
      body: "Uitschrijven kan hier.",
      sender: "Marketing <nieuwsbrief@test.nl>",
      pdf_flag: false,
      received_date: new Date().toISOString(),
      attachment_path: null,
      forward_status: "pending",
      forwarded_at: null,
    };

    const res = await classifyEmailRecord(mockEmail, {
      supabaseClient: mockSupabase,
      enableLLM: false,
    });

    expect(res.result.verdict).toBe("not_invoice");
    expect(insertedClassification.length).toBe(1);
    expect(insertedClassification[0].verdict).toBe("not_invoice");
    expect(updatedEmails.length).toBe(1);
    expect(updatedEmails[0].forward_status).toBe("skipped");
  });

  it("classifyUnclassifiedEmails filters out already classified emails and processes remaining ones", async () => {
    const mockEmails: EmailRow[] = [
      {
        id: "email-1",
        emailbox_id: "conn-1",
        provider_message_id: "p-1",
        subject: "Factuur Wella 2026-001",
        body: "Factuur bijgevoegd.",
        sender: "Wella Professionals",
        pdf_flag: true,
        received_date: "2026-11-20T10:00:00Z",
        attachment_path: "/path/wella.pdf",
        forward_status: "pending",
        forwarded_at: null,
      },
      {
        id: "email-2",
        emailbox_id: "conn-1",
        provider_message_id: "p-2",
        subject: "Reeds geclassificeerd",
        body: "Test",
        sender: "Test",
        pdf_flag: false,
        received_date: "2026-11-20T09:00:00Z",
        attachment_path: null,
        forward_status: "forwarded",
        forwarded_at: "2026-11-20T09:05:00Z",
      },
      {
        id: "email-3",
        emailbox_id: "conn-1",
        provider_message_id: "p-3",
        subject: "Nieuwsbrief sale afmelden",
        body: "Korting en actiecode. Uitschrijven.",
        sender: "Marketing <info@promo.nl>",
        pdf_flag: false,
        received_date: "2026-11-20T08:00:00Z",
        attachment_path: null,
        forward_status: "pending",
        forwarded_at: null,
      },
    ];

    const mockClassifications = [
      { email_id: "email-2" }, // email-2 is al geclassificeerd
    ];

    const insertedRows: any[] = [];

    const mockSupabase: any = {
      from: vi.fn((table: string) => {
        if (table === "email") {
          return {
            select: vi.fn(() => ({
              order: vi.fn(() => ({
                limit: vi.fn().mockResolvedValue({ data: mockEmails, error: null }),
              })),
            })),
            update: vi.fn(() => ({
              eq: vi.fn().mockResolvedValue({ data: null, error: null }),
            })),
          };
        }
        if (table === "classification") {
          return {
            select: vi.fn(() => ({
              in: vi.fn().mockResolvedValue({ data: mockClassifications, error: null }),
            })),
            insert: vi.fn((row: any) => {
              insertedRows.push(row);
              return {
                select: vi.fn(() => ({
                  single: vi.fn().mockResolvedValue({
                    data: { id: `cls_${Date.now()}`, ...row },
                    error: null,
                  }),
                })),
              };
            }),
          };
        }
        return {};
      }),
    };

    const summary = await classifyUnclassifiedEmails({
      supabaseClient: mockSupabase,
      enableLLM: false,
    });

    expect(summary.totalFound).toBe(2); // email-1 en email-3
    expect(summary.classified).toBe(2);
    expect(summary.invoices).toBe(1); // email-1
    expect(summary.notInvoices).toBe(1); // email-3
    expect(summary.failed).toBe(0);
    expect(insertedRows.length).toBe(2);
  });
});

describe("Classify Cron Route Handler (/api/cron/classify-emails)", () => {
  const TEST_SECRET = "kamiflow_test_cron_secret_789";
  const originalEnvSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    process.env.CRON_SECRET = originalEnvSecret;
    vi.restoreAllMocks();
  });

  describe("extractClassifyCronOptions", () => {
    it("extracts options from query parameters", async () => {
      const req = new NextRequest(
        "http://localhost:3000/api/cron/classify-emails?limit=15&enableLLM=false&forceLLM=true"
      );
      const options = await extractClassifyCronOptions(req);
      expect(options).toEqual({
        limit: 15,
        enableLLM: false,
        forceLLM: true,
      });
    });

    it("extracts options from JSON body in POST requests", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/classify-emails", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          limit: 30,
          enableLLM: true,
          forceLLM: false,
        }),
      });
      const options = await extractClassifyCronOptions(req);
      expect(options).toEqual({
        limit: 30,
        enableLLM: true,
        forceLLM: false,
      });
    });
  });

  describe("Route /api/cron/classify-emails", () => {
    it("returns 500 when CRON_SECRET is not configured on the server", async () => {
      delete process.env.CRON_SECRET;

      const req = new NextRequest("http://localhost:3000/api/cron/classify-emails", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });

      const response = await GET(req);
      expect(response.status).toBe(500);

      const json = await response.json();
      expect(json.success).toBe(false);
      expect(json.error).toContain("CRON_SECRET is niet ingesteld");
    });

    it("returns 401 when request is not authorized", async () => {
      const req = new NextRequest("http://localhost:3000/api/cron/classify-emails", {
        headers: { authorization: "Bearer invalid_secret" },
      });

      const response = await GET(req);
      expect(response.status).toBe(401);

      const json = await response.json();
      expect(json.success).toBe(false);
      expect(json.error).toContain("Niet geautoriseerd");
    });

    it("returns 200 with GET request when authorized via Bearer token", async () => {
      vi.spyOn(classificationModule, "classifyUnclassifiedEmails").mockResolvedValueOnce({
        totalFound: 4,
        classified: 4,
        invoices: 3,
        notInvoices: 1,
        unsure: 0,
        failed: 0,
        errors: [],
      });

      const req = new NextRequest(
        "http://localhost:3000/api/cron/classify-emails?limit=10",
        {
          headers: { authorization: `Bearer ${TEST_SECRET}` },
        }
      );

      const response = await GET(req);
      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.summary.classified).toBe(4);
      expect(json.summary.invoices).toBe(3);
      expect(json.summary.notInvoices).toBe(1);
    });

    it("returns 200 with POST request when authorized via x-cron-secret header", async () => {
      vi.spyOn(classificationModule, "classifyUnclassifiedEmails").mockResolvedValueOnce({
        totalFound: 2,
        classified: 2,
        invoices: 2,
        notInvoices: 0,
        unsure: 0,
        failed: 0,
        errors: [],
      });

      const req = new NextRequest("http://localhost:3000/api/cron/classify-emails", {
        method: "POST",
        headers: {
          "x-cron-secret": TEST_SECRET,
          "content-type": "application/json",
        },
        body: JSON.stringify({ limit: 5, enableLLM: false }),
      });

      const response = await POST(req);
      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.summary.invoices).toBe(2);
    });

    it("returns 500 when classifyUnclassifiedEmails throws an unhandled error", async () => {
      vi.spyOn(classificationModule, "classifyUnclassifiedEmails").mockRejectedValueOnce(
        new Error("Database connection dropped")
      );

      const req = new NextRequest("http://localhost:3000/api/cron/classify-emails", {
        headers: { authorization: `Bearer ${TEST_SECRET}` },
      });

      const response = await GET(req);
      expect(response.status).toBe(500);

      const json = await response.json();
      expect(json.success).toBe(false);
      expect(json.message).toContain("Database connection dropped");
    });
  });
});
