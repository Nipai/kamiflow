import { NextRequest, NextResponse } from "next/server";
import { forwardPendingInvoices } from "@/lib/forwarding";
import { verifyCronSecret, extractForwardCronOptions } from "@/lib/cron";

export const dynamic = "force-dynamic";

/**
 * Gemeenschappelijke handler voor GET en POST cron triggers om facturen door te sturen naar de boekhouding.
 */
async function handleForward(request: NextRequest) {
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
    const options = await extractForwardCronOptions(request);
    const summary = await forwardPendingInvoices(options);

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
    console.error("Fout tijdens doorsturen van facturen:", error);
    const message = error instanceof Error ? error.message : String(error);

    return NextResponse.json(
      {
        success: false,
        error: "Doorsturen van facturen mislukt",
        message,
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleForward(request);
}

export async function POST(request: NextRequest) {
  return handleForward(request);
}
