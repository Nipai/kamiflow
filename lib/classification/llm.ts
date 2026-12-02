import { CheckLabel, Checker } from "@/lib/database.types";
import { ClassificationInput } from "./heuristic";

export interface LLMOptions {
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  openAiApiKey?: string;
  openAiBaseUrl?: string;
}

export interface LLMClassificationResult {
  verdict: CheckLabel;
  confidence: number;
  source: Checker;
  model_version: string;
  reason: string;
}

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const DEFAULT_MODEL = "qwen2.5:1.5b";
const DEFAULT_TIMEOUT_MS = 45000;

/**
 * Hulpfunctie om JSON veilig te parsen, zelfs als het model het verpakt in Markdown codeblokken.
 */
export function extractJsonFromResponse(rawText: string): any {
  let cleaned = rawText.trim();
  // Verwijder eventuele ```json ... ``` codeblokken
  const jsonBlockMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (jsonBlockMatch) {
    cleaned = jsonBlockMatch[1].trim();
  }

  // Zoek naar het eerste { tot en met het laatste }
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.substring(firstBrace, lastBrace + 1);
  }

  return JSON.parse(cleaned);
}

/**
 * Classificeert een e-mail met behulp van een Large Language Model (Ollama lokaal of OpenAI API).
 */
export async function classifyWithLLM(
  input: ClassificationInput,
  options?: LLMOptions
): Promise<LLMClassificationResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const model =
    options?.model || process.env.OLLAMA_MODEL || DEFAULT_MODEL;

  const promptDetails = [
    `Afzender: ${input.sender || "Onbekend"}`,
    `Onderwerp: ${input.subject || "Geen onderwerp"}`,
    `PDF-bijlage aanwezig: ${input.pdf_flag ? "Ja" : "Nee"}`,
    `Inhoud snippet: ${(input.body || "").slice(0, 1500)}`,
  ].join("\n");

  const systemInstruction = `Classificeer e-mails voor de boekhouding van een kapsalon (KamiFlow).
Antwoord ALLEEN in valide JSON: {"verdict": "invoice" | "not_invoice" | "unsure", "confidence": <getal tussen 0.0 en 1.0>, "reason": "<korte toelichting in het Nederlands>"}.

Regels:
- "invoice": Alleen als het om een inkoopfactuur, rekening, creditnota, betalingsbewijs, bon, bestelling met bedrag/BTW of transactiekostenoverzicht gaat.
- "not_invoice": Nieuwsbrieven, uitnodigingen, workshops, reclame, verzendupdates zonder bedrag/factuur, wachtwoordmails.
- "unsure": Alleen als het echt onduidelijk is.

Voorbeelden:
1) Onderwerp: Uitnodiging workshop kleuren -> {"verdict":"not_invoice","confidence":0.95,"reason":"Uitnodiging voor een workshop, geen factuur of betalingsbewijs."}
2) Onderwerp: Uw document 2026-12 | Totaal EUR 89,00 incl BTW -> {"verdict":"invoice","confidence":0.95,"reason":"Bevat factuur/documentnummer en BTW-bedrag."}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const openAiApiKey =
      options?.openAiApiKey || process.env.OPENAI_API_KEY;

    let responseText = "";

    if (openAiApiKey) {
      // 1. OpenAI-compatibele API route
      const baseUrl = (
        options?.openAiBaseUrl ||
        process.env.OPENAI_BASE_URL ||
        "https://api.openai.com/v1"
      ).replace(/\/+$/, "");

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openAiApiKey}`,
        },
        body: JSON.stringify({
          model: model || "gpt-4o-mini",
          messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: promptDetails },
          ],
          temperature: 0.1,
          response_format: { type: "json_object" },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`OpenAI API HTTP error: ${res.status} ${res.statusText}`);
      }

      const json = await res.json();
      responseText = json.choices?.[0]?.message?.content || "";
    } else {
      // 2. Ollama API route (lokaal)
      const baseUrl = (
        options?.baseUrl ||
        process.env.OLLAMA_BASE_URL ||
        DEFAULT_OLLAMA_BASE_URL
      ).replace(/\/+$/, "");

      const res = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: promptDetails },
          ],
          format: "json",
          stream: false,
          options: {
            temperature: 0.0,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Ollama HTTP error: ${res.status} ${res.statusText}`);
      }

      const json = await res.json();
      responseText = json.message?.content || "";
    }

    clearTimeout(timeoutId);

    const parsed = extractJsonFromResponse(responseText);

    let verdict: CheckLabel = "unsure";
    if (parsed.verdict === "invoice" || parsed.verdict === "not_invoice" || parsed.verdict === "unsure") {
      verdict = parsed.verdict;
    }

    let confidence = 0.5;
    if (typeof parsed.confidence === "number" && !isNaN(parsed.confidence)) {
      confidence = Math.max(0.0, Math.min(1.0, parsed.confidence));
    }

    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim().length > 0
        ? parsed.reason.trim()
        : verdict === "invoice"
        ? "AI herkent factuur"
        : verdict === "not_invoice"
        ? "AI herkent niet als factuur"
        : "AI is onzeker over de inhoud";

    return {
      verdict,
      confidence: Number(confidence.toFixed(2)),
      source: "llm",
      model_version: `llm-${model}`,
      reason,
    };
  } catch (error) {
    clearTimeout(timeoutId);
    const isAbort = error instanceof Error && error.name === "AbortError";
    const errorMessage = isAbort
      ? `LLM aanroep time-out na ${timeoutMs}ms`
      : error instanceof Error
      ? error.message
      : String(error);

    return {
      verdict: "unsure",
      confidence: 0.5,
      source: "llm",
      model_version: `llm-${model}-fallback`,
      reason: `LLM-fallback niet beschikbaar (${errorMessage})`,
    };
  }
}
