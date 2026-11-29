import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { SupabaseClient } from "@supabase/supabase-js";
import { Database, EmailConnectionRow, EmailRow } from "@/lib/database.types";
import { decodeBase64 } from "@/lib/mail/fetcher";
import { getValidAccessToken } from "@/lib/tokens";

export interface ResolvedPdf {
  filename: string;
  buffer: Buffer;
  contentType: string;
  isGenerated: boolean;
}

export interface EmailDataForPdf {
  subject: string | null;
  sender: string | null;
  receivedDate?: string | null;
  body: string | null;
  providerMessageId?: string | null;
}

/**
 * Verwijdert HTML tags en decodeert HTML entities naar leesbare platte tekst.
 */
export function stripHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*[\/]?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<\/td>/gi, "  |  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Sanitizeert tekst zodat standaard PDF-fonts (WinAnsi/Latin-1) geen foutmeldingen geven.
 */
export function sanitizePdfText(text: string): string {
  if (!text) return "";
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/€/g, "EUR ")
    .replace(/[^\x20-\x7E\xA0-\xFF\n\r\t]/g, " ");
}

/**
 * Splitst tekst in regels die binnen een maximale tekenbreedte passen.
 */
function wrapText(text: string, maxCharsPerLine: number = 85): string[] {
  const result: string[] = [];
  const lines = text.split("\n");

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line.length <= maxCharsPerLine) {
      result.push(line);
      continue;
    }

    const words = line.split(" ");
    let currentLine = "";

    for (const word of words) {
      if ((currentLine + (currentLine ? " " : "") + word).length <= maxCharsPerLine) {
        currentLine += (currentLine ? " " : "") + word;
      } else {
        if (currentLine) {
          result.push(currentLine);
        }
        currentLine = word;
      }
    }
    if (currentLine) {
      result.push(currentLine);
    }
  }

  return result;
}

/**
 * Genereert een verzorgde A4 PDF van een e-mailbericht wanneer er geen originele PDF is bijgevoegd.
 */
export async function generatePdfFromEmail(data: EmailDataForPdf): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Factuur - ${data.subject || "Zonder onderwerp"}`);
  pdfDoc.setAuthor("KamiFlow Factuur Automatisering");
  pdfDoc.setSubject("Automatisch gegenereerde PDF-factuur");

  const regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const cleanSubject = sanitizePdfText(data.subject || "Geen onderwerp vermeld");
  const cleanSender = sanitizePdfText(data.sender || "Onbekende afzender");
  const cleanDate = sanitizePdfText(data.receivedDate || new Date().toISOString().slice(0, 10));
  const rawBodyText = data.body ? stripHtml(data.body) : "(Geen inhoud gevonden in de e-mail)";
  const cleanBody = sanitizePdfText(rawBodyText);

  // Pagina instellingen (A4: 595.28 x 841.89 pt)
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 50;
  const contentWidth = pageWidth - margin * 2;

  // Kleuren: Wabi-Sabi esthetiek (saliegroen accent, leigrijs tekst)
  const primaryColor = rgb(0.18, 0.35, 0.26); // #2d5a43
  const secondaryColor = rgb(0.4, 0.45, 0.42);
  const darkText = rgb(0.12, 0.14, 0.13);
  const borderColor = rgb(0.85, 0.88, 0.86);
  const lightBg = rgb(0.96, 0.97, 0.96);

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  // 1. Header balk
  page.drawRectangle({
    x: margin,
    y: y - 28,
    width: contentWidth,
    height: 38,
    color: lightBg,
    borderColor: borderColor,
    borderWidth: 1,
  });

  page.drawText("KamiFlow", {
    x: margin + 12,
    y: y - 16,
    size: 14,
    font: boldFont,
    color: primaryColor,
  });

  page.drawText("|  Factuur & Administratiedocument", {
    x: margin + 85,
    y: y - 16,
    size: 10,
    font: regularFont,
    color: secondaryColor,
  });

  y -= 48;

  // 2. Metadata Box
  const metaBoxHeight = 72;
  page.drawRectangle({
    x: margin,
    y: y - metaBoxHeight,
    width: contentWidth,
    height: metaBoxHeight,
    color: lightBg,
    borderColor: borderColor,
    borderWidth: 1,
  });

  page.drawText("Afzender:", {
    x: margin + 12,
    y: y - 18,
    size: 9,
    font: boldFont,
    color: secondaryColor,
  });
  page.drawText(cleanSender.slice(0, 75), {
    x: margin + 80,
    y: y - 18,
    size: 9,
    font: regularFont,
    color: darkText,
  });

  page.drawText("Datum:", {
    x: margin + 12,
    y: y - 34,
    size: 9,
    font: boldFont,
    color: secondaryColor,
  });
  page.drawText(cleanDate, {
    x: margin + 80,
    y: y - 34,
    size: 9,
    font: regularFont,
    color: darkText,
  });

  page.drawText("Onderwerp:", {
    x: margin + 12,
    y: y - 50,
    size: 9,
    font: boldFont,
    color: secondaryColor,
  });
  page.drawText(cleanSubject.slice(0, 75), {
    x: margin + 80,
    y: y - 50,
    size: 9,
    font: boldFont,
    color: primaryColor,
  });

  if (data.providerMessageId) {
    page.drawText(`Ref: ${data.providerMessageId.slice(0, 30)}`, {
      x: margin + contentWidth - 140,
      y: y - 18,
      size: 8,
      font: regularFont,
      color: secondaryColor,
    });
  }

  y -= metaBoxHeight + 25;

  // 3. Sectiekop
  page.drawText("E-mailinhoud & Factuurdetails", {
    x: margin,
    y: y,
    size: 11,
    font: boldFont,
    color: primaryColor,
  });

  y -= 8;
  page.drawLine({
    start: { x: margin, y },
    end: { x: margin + contentWidth, y },
    thickness: 1,
    color: borderColor,
  });

  y -= 18;

  // 4. Body regels met automatisch wrappen en paginering
  const bodyLines = wrapText(cleanBody, 85);
  const lineHeight = 14;
  const bottomLimit = margin + 30;

  for (const line of bodyLines) {
    if (y < bottomLimit) {
      // Voeg paginanummering toe aan huidige pagina
      page.drawText("Automatisch doorgestuurd door KamiFlow  -  Pagina vervolg...", {
        x: margin,
        y: margin - 10,
        size: 8,
        font: regularFont,
        color: secondaryColor,
      });

      // Maak nieuwe pagina aan
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin - 20;

      page.drawText("KamiFlow  -  Vervolg factuurdocument", {
        x: margin,
        y: y,
        size: 9,
        font: boldFont,
        color: primaryColor,
      });

      y -= 10;
      page.drawLine({
        start: { x: margin, y },
        end: { x: margin + contentWidth, y },
        thickness: 0.5,
        color: borderColor,
      });
      y -= 18;
    }

    page.drawText(line, {
      x: margin,
      y,
      size: 9.5,
      font: regularFont,
      color: darkText,
    });

    y -= lineHeight;
  }

  // Voettekst op laatste pagina
  page.drawText("Automatisch gegenereerd en verzonden door KamiFlow voor de salonadministratie.", {
    x: margin,
    y: margin - 15,
    size: 7.5,
    font: regularFont,
    color: secondaryColor,
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

/**
 * Downloadt een PDF-bijlage via de Gmail REST API v1.
 */
export async function downloadAttachmentFromGmail(
  accessToken: string,
  messageId: string,
  options?: { fetchFn?: typeof fetch }
): Promise<{ filename: string; buffer: Buffer; contentType: string } | null> {
  const customFetch = options?.fetchFn || fetch;

  const msgRes = await customFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}?format=full`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    }
  );

  if (!msgRes.ok) {
    return null;
  }

  const msgData = await msgRes.json();
  const payload = msgData?.payload;
  if (!payload) return null;

  // Zoek recursief naar PDF attachment
  interface FoundPart {
    filename: string;
    mimeType: string;
    attachmentId?: string;
    data?: string;
  }

  let pdfPart: FoundPart | null = null;

  function findPdfPart(parts?: any[]) {
    if (!Array.isArray(parts) || pdfPart) return;

    for (const part of parts) {
      const mime = (part.mimeType || "").toLowerCase();
      const fn = (part.filename || "").trim();

      if (mime === "application/pdf" || mime.includes("pdf") || fn.toLowerCase().endsWith(".pdf")) {
        pdfPart = {
          filename: fn || "factuur.pdf",
          mimeType: mime || "application/pdf",
          attachmentId: part.body?.attachmentId,
          data: part.body?.data,
        };
        return;
      }

      if (part.parts) {
        findPdfPart(part.parts);
      }
    }
  }

  if (payload.parts) {
    findPdfPart(payload.parts);
  }

  if (!pdfPart) {
    return null;
  }

  const finalPart: FoundPart = pdfPart;

  // Scenario 1: Data zit direct inline in part.body.data
  if (finalPart.data) {
    const cleanStr = finalPart.data.replace(/-/g, "+").replace(/_/g, "/");
    const buffer = Buffer.from(cleanStr, "base64");
    return {
      filename: finalPart.filename,
      buffer,
      contentType: "application/pdf",
    };
  }

  // Scenario 2: Data moet worden opgehaald via attachmentId endpoint
  if (finalPart.attachmentId) {
    const attRes = await customFetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${finalPart.attachmentId}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      }
    );

    if (!attRes.ok) {
      return null;
    }

    const attData = await attRes.json();
    if (attData?.data) {
      const cleanStr = attData.data.replace(/-/g, "+").replace(/_/g, "/");
      const buffer = Buffer.from(cleanStr, "base64");
      return {
        filename: finalPart.filename,
        buffer,
        contentType: "application/pdf",
      };
    }
  }

  return null;
}

/**
 * Downloadt een PDF-bijlage via Microsoft Graph API v1.0.
 */
export async function downloadAttachmentFromGraph(
  accessToken: string,
  messageId: string,
  options?: { fetchFn?: typeof fetch }
): Promise<{ filename: string; buffer: Buffer; contentType: string } | null> {
  const customFetch = options?.fetchFn || fetch;

  const url = `https://graph.microsoft.com/v1.0/me/messages/${messageId}/attachments`;
  const res = await customFetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    return null;
  }

  const data = await res.json();
  const attachments = Array.isArray(data?.value) ? data.value : [];

  const pdfAtt = attachments.find((att: any) => {
    const ct = (att.contentType || "").toLowerCase();
    const name = (att.name || "").toLowerCase();
    return ct === "application/pdf" || ct.includes("pdf") || name.endsWith(".pdf");
  });

  if (!pdfAtt) {
    return null;
  }

  const filename = pdfAtt.name || "factuur.pdf";

  // Scenario 1: contentBytes zit direct in de response
  if (pdfAtt.contentBytes) {
    const buffer = Buffer.from(pdfAtt.contentBytes, "base64");
    return {
      filename,
      buffer,
      contentType: "application/pdf",
    };
  }

  // Scenario 2: Raw stream ophalen via /$value
  if (pdfAtt.id) {
    const rawRes = await customFetch(
      `https://graph.microsoft.com/v1.0/me/messages/${messageId}/attachments/${pdfAtt.id}/$value`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );

    if (rawRes.ok) {
      const arrayBuf = await rawRes.arrayBuffer();
      return {
        filename,
        buffer: Buffer.from(arrayBuf),
        contentType: "application/pdf",
      };
    }
  }

  return null;
}

/**
 * Haalt de PDF op voor een e-mailbericht:
 * - Indien `pdf_flag = true`: tracht de originele bijlage te downloaden via Gmail of Graph API.
 * - Indien geen bijlage of bij mislukte download: genereert automatisch een professionele A4 PDF.
 */
export async function resolveInvoicePdf(
  email: EmailRow,
  connection?: EmailConnectionRow | null,
  options?: {
    fetchFn?: typeof fetch;
    supabase?: SupabaseClient<Database>;
    forceGenerated?: boolean;
  }
): Promise<ResolvedPdf> {
  // Als expliciet om een gegenereerde PDF wordt gevraagd of er geen PDF-flag is
  if (options?.forceGenerated || !email.pdf_flag || !connection) {
    const genBuffer = await generatePdfFromEmail({
      subject: email.subject,
      sender: email.sender,
      receivedDate: email.received_date,
      body: email.body,
      providerMessageId: email.provider_message_id,
    });
    const filename = `factuur_${email.id.slice(0, 8)}.pdf`;
    return {
      filename,
      buffer: genBuffer,
      contentType: "application/pdf",
      isGenerated: true,
    };
  }

  // Probeer originele PDF te downloaden
  try {
    let accessToken: string | null = null;
    if (connection.is_active) {
      const tokenRes = await getValidAccessToken(connection, {
        supabase: options?.supabase,
      });
      accessToken = tokenRes.accessToken;
    }

    if (accessToken) {
      let downloaded: { filename: string; buffer: Buffer; contentType: string } | null = null;

      if (connection.email_provider === "gmail") {
        downloaded = await downloadAttachmentFromGmail(
          accessToken,
          email.provider_message_id,
          { fetchFn: options?.fetchFn }
        );
      } else if (connection.email_provider === "outlook") {
        downloaded = await downloadAttachmentFromGraph(
          accessToken,
          email.provider_message_id,
          { fetchFn: options?.fetchFn }
        );
      }

      if (downloaded && downloaded.buffer.length > 0) {
        return {
          filename: downloaded.filename,
          buffer: downloaded.buffer,
          contentType: downloaded.contentType,
          isGenerated: false,
        };
      }
    }
  } catch (err) {
    console.warn(`Kon originele PDF niet downloaden voor mail ${email.id}, valt terug op generatie:`, err);
  }

  // Veilige fallback naar PDF-generatie
  const fallbackBuffer = await generatePdfFromEmail({
    subject: email.subject,
    sender: email.sender,
    receivedDate: email.received_date,
    body: email.body,
    providerMessageId: email.provider_message_id,
  });

  return {
    filename: `factuur_${email.id.slice(0, 8)}.pdf`,
    buffer: fallbackBuffer,
    contentType: "application/pdf",
    isGenerated: true,
  };
}
