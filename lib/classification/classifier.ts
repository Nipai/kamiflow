import { createAdminClient } from "@/lib/supabase/admin";
import {
  EmailRow,
  ClassificationRow,
  ClassificationInsert,
  CheckLabel,
  Checker,
} from "@/lib/database.types";
import {
  ClassificationInput,
  HeuristicClassificationResult,
  classifyWithHeuristics,
} from "./heuristic";
import {
  LLMOptions,
  LLMClassificationResult,
  classifyWithLLM,
} from "./llm";

export interface ClassifyOptions {
  enableLLM?: boolean;
  forceLLM?: boolean;
  llmOptions?: LLMOptions;
}

export interface UnifiedClassificationResult {
  verdict: CheckLabel;
  confidence: number;
  source: Checker;
  model_version: string;
  reason: string;
  matchedKeywords?: string[];
}

export interface ClassifyRecordOptions extends ClassifyOptions {
  supabaseClient?: ReturnType<typeof createAdminClient>;
}

export interface BatchClassifyOptions extends ClassifyOptions {
  limit?: number;
  supabaseClient?: ReturnType<typeof createAdminClient>;
}

export interface BatchClassificationSummary {
  totalFound: number;
  classified: number;
  invoices: number;
  notInvoices: number;
  unsure: number;
  failed: number;
  errors: Array<{ emailId: string; error: string }>;
}

/**
 * Classificeert de inhoud van een e-mail via de tweetraps-engine:
 * 1. Heuristische snelle filter (trefwoorden, afzender en PDF).
 * 2. LLM fallback voor twijfelgevallen ('unsure') of wanneer expliciet geforceerd.
 */
export async function classifyEmailContent(
  input: ClassificationInput,
  options?: ClassifyOptions
): Promise<UnifiedClassificationResult> {
  const forceLLM = Boolean(options?.forceLLM);
  const enableLLM = options?.enableLLM !== false;

  // 1. Direct LLM als dit expliciet gevraagd wordt
  if (forceLLM && enableLLM) {
    const llmRes = await classifyWithLLM(input, options?.llmOptions);
    return {
      verdict: llmRes.verdict,
      confidence: llmRes.confidence,
      source: llmRes.source,
      model_version: llmRes.model_version,
      reason: llmRes.reason,
    };
  }

  // 2. Stap 1: Heuristieken
  const heuristicRes = classifyWithHeuristics(input);

  // Als de heuristiek een duidelijk oordeel geeft (invoice of not_invoice),
  // of als LLM uitgeschakeld is, retourneren we direct de heuristiek.
  if (heuristicRes.verdict !== "unsure" || !enableLLM) {
    return {
      verdict: heuristicRes.verdict,
      confidence: heuristicRes.confidence,
      source: heuristicRes.source,
      model_version: heuristicRes.model_version,
      reason: heuristicRes.reason,
      matchedKeywords: heuristicRes.matchedKeywords,
    };
  }

  // 3. Stap 2: LLM fallback voor twijfelgevallen ('unsure')
  const llmRes = await classifyWithLLM(input, options?.llmOptions);

  // Als LLM een helder oordeel geeft, geef dat voorrang
  if (llmRes.verdict !== "unsure") {
    return {
      verdict: llmRes.verdict,
      confidence: llmRes.confidence,
      source: llmRes.source,
      model_version: llmRes.model_version,
      reason: llmRes.reason,
      matchedKeywords: heuristicRes.matchedKeywords,
    };
  }

  // Als LLM eveneens onzeker is of faalt, behouden we het 'unsure' verdict met gecombineerde reden
  return {
    verdict: "unsure",
    confidence: Math.min(heuristicRes.confidence, llmRes.confidence),
    source: llmRes.source,
    model_version: `${heuristicRes.model_version}+${llmRes.model_version}`,
    reason: `${heuristicRes.reason}. ${llmRes.reason}`,
    matchedKeywords: heuristicRes.matchedKeywords,
  };
}

/**
 * Classificeert een database-record uit de `email` tabel en slaat de classificatie op.
 */
export async function classifyEmailRecord(
  email: EmailRow,
  options?: ClassifyRecordOptions
): Promise<{
  email: EmailRow;
  classification: ClassificationRow;
  result: UnifiedClassificationResult;
}> {
  const supabase = options?.supabaseClient || createAdminClient();

  const result = await classifyEmailContent(
    {
      subject: email.subject,
      body: email.body,
      sender: email.sender,
      pdf_flag: email.pdf_flag,
    },
    options
  );

  const newClassification: ClassificationInsert = {
    email_id: email.id,
    source: result.source,
    verdict: result.verdict,
    confidence: result.confidence,
    model_version: result.model_version,
    created_at: new Date().toISOString(),
  };

  const { data: insertedClass, error: classError } = await supabase
    .from("classification")
    .insert(newClassification as any)
    .select()
    .single();

  if (classError) {
    throw new Error(`Fout bij opslaan van classification voor email ${email.id}: ${classError.message}`);
  }

  // Als het definitief géén factuur is, markeren we de email direct als 'skipped'
  // zodat een latere doorstuur-cron (Stap 5) deze overslaat.
  if (result.verdict === "not_invoice") {
    await supabase
      .from("email")
      .update({ forward_status: "skipped" })
      .eq("id", email.id);
  }

  return {
    email,
    classification: (insertedClass as ClassificationRow) || {
      id: `cls_${Date.now()}`,
      ...newClassification,
    },
    result,
  };
}

/**
 * Verwerkt een batch van ongeclassificeerde e-mails in de database.
 */
export async function classifyUnclassifiedEmails(
  options?: BatchClassifyOptions
): Promise<BatchClassificationSummary> {
  const supabase = options?.supabaseClient || createAdminClient();
  const limit = options?.limit ?? 25;

  const summary: BatchClassificationSummary = {
    totalFound: 0,
    classified: 0,
    invoices: 0,
    notInvoices: 0,
    unsure: 0,
    failed: 0,
    errors: [],
  };

  // 1. Haal recente e-mails op
  const { data: emailRows, error: emailError } = await supabase
    .from("email")
    .select("*")
    .order("received_date", { ascending: false })
    .limit(Math.max(limit * 3, 50));

  if (emailError) {
    throw new Error(`Fout bij ophalen van emails voor classificatie: ${emailError.message}`);
  }

  if (!emailRows || emailRows.length === 0) {
    return summary;
  }

  // 2. Haal bestaande classificaties op voor deze e-mails
  const emailIds = emailRows.map((e) => e.id);
  const { data: classRows, error: classError } = await supabase
    .from("classification")
    .select("email_id")
    .in("email_id", emailIds);

  if (classError) {
    throw new Error(`Fout bij ophalen van bestaande classificaties: ${classError.message}`);
  }

  const classifiedEmailIdSet = new Set((classRows || []).map((c) => c.email_id));

  // 3. Filter de ongeclassificeerde e-mails
  const unclassifiedEmails = emailRows
    .filter((e) => !classifiedEmailIdSet.has(e.id))
    .slice(0, limit);

  summary.totalFound = unclassifiedEmails.length;

  if (unclassifiedEmails.length === 0) {
    return summary;
  }

  // 4. Classificeer de e-mails opeenvolgend of parallel met foutisolatie
  for (const email of unclassifiedEmails) {
    try {
      const { result } = await classifyEmailRecord(email, options);
      summary.classified++;

      if (result.verdict === "invoice") {
        summary.invoices++;
      } else if (result.verdict === "not_invoice") {
        summary.notInvoices++;
      } else {
        summary.unsure++;
      }
    } catch (err) {
      summary.failed++;
      const msg = err instanceof Error ? err.message : String(err);
      summary.errors.push({
        emailId: email.id,
        error: msg,
      });
      console.error(`Fout bij classificatie van e-mail ${email.id}:`, err);
    }
  }

  return summary;
}
