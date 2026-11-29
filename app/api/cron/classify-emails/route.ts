import { NextRequest, NextResponse } from "next/server";
import { classifyUnclassifiedEmails } from "@/lib/classification";
import { verifyCronSecret, extractClassifyCronOptions } from "@/lib/cron";

export const dynamic = "force-dynamic";

/**
 * Gemeenschappelijke handler voor GET en POST cron triggers om ongeclassificeerde e-mails te verwerken.
 */
async function handleClassify(request: NextRequest) {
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
    const options = await extractClassifyCronOptions(request);
    const summary = await classifyUnclassifiedEmails(options);

    const isFullySuccessful = summary.failed === 0;

    return NextResponse.json(
      {
        success: isFullySuccessful,
        timestamp: new Date().toISOString(),
        summary,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Fout tijdens e-mailclassificatie:", error);
    const message = error instanceof Error ? error.message : String(error);

    return NextResponse.json(
      {
        success: false,
        error: "Classificatie van e-mails mislukt",
        message,
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleClassify(request);
}

export async function POST(request: NextRequest) {
  return handleClassify(request);
}
