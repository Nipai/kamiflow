import { NextRequest, NextResponse } from "next/server";
import { runMasterSyncPipeline } from "@/lib/pipeline";
import { verifyCronSecret, extractMasterCronOptions } from "@/lib/cron";

export const dynamic = "force-dynamic";

/**
 * Gemeenschappelijke handler voor GET en POST master cron triggers.
 * Doorloopt achtereenvolgens:
 * 1. Synchronisatie van actieve mailboxen
 * 2. Factuurclassificatie van nieuwe berichten
 * 3. Doorsturen van goedgekeurde facturen naar de boekhouding
 */
async function handleMasterPipeline(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret || cronSecret.trim().length === 0) {
    console.error("CRON_SECRET is niet geconfigureerd in de omgevingsvariabelen");
    return NextResponse.json(
      {
        success: false,
        error: "Serverconfiguratiefout: CRON_SECRET is niet ingesteld",
      },
      { status: 500 }
    );
  }

  const isAuthorized = verifyCronSecret(request, cronSecret);
  if (!isAuthorized) {
    return NextResponse.json(
      {
        success: false,
        error: "Niet geautoriseerd: ongeldig of ontbrekend cron-geheim",
      },
      { status: 401 }
    );
  }

  try {
    const options = await extractMasterCronOptions(request);

    const pipelineOptions = {
      stopOnError: options.stopOnError,
      steps: {
        sync: options.steps?.sync ?? !options.skipSync,
        classify: options.steps?.classify ?? !options.skipClassify,
        forward: options.steps?.forward ?? !options.skipForward,
      },
      syncOptions: {
        maxResults: options.maxResults ?? options.syncOptions?.maxResults,
        bufferSeconds: options.bufferSeconds ?? options.syncOptions?.bufferSeconds,
        forceRefresh: options.forceRefresh ?? options.syncOptions?.forceRefresh,
      },
      classifyOptions: {
        limit:
          options.classifyLimit ??
          options.limit ??
          options.classifyOptions?.limit,
        enableLLM: options.enableLLM ?? options.classifyOptions?.enableLLM,
        forceLLM: options.forceLLM ?? options.classifyOptions?.forceLLM,
      },
      forwardOptions: {
        limit:
          options.forwardLimit ?? options.limit ?? options.forwardOptions?.limit,
        forceGeneratedPdf:
          options.forceGeneratedPdf ??
          options.forwardOptions?.forceGeneratedPdf,
        dryRun: options.dryRun ?? options.forwardOptions?.dryRun,
      },
    };

    const summary = await runMasterSyncPipeline(pipelineOptions);

    return NextResponse.json(
      {
        success: summary.success,
        timestamp: summary.timestamp,
        durationMs: summary.durationMs,
        summary,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Fout tijdens uitvoeren van de master sync pipeline:", error);
    const message = error instanceof Error ? error.message : String(error);

    return NextResponse.json(
      {
        success: false,
        error: "Master sync pipeline uitvoering mislukt",
        message,
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleMasterPipeline(request);
}

export async function POST(request: NextRequest) {
  return handleMasterPipeline(request);
}
