import { CheckLabel, Checker } from "@/lib/database.types";

export interface ClassificationInput {
  subject?: string | null;
  body?: string | null;
  sender?: string | null;
  pdf_flag?: boolean;
}

export interface HeuristicClassificationResult {
  verdict: CheckLabel;
  confidence: number;
  source: Checker;
  model_version: string;
  matchedKeywords: string[];
  reason: string;
  score: number;
}

// Salon-specifieke leveranciers, merken en groothandels
export const SALON_BRANDS = [
  "wella",
  "keune",
  "l'oréal",
  "loreal",
  "davines",
  "schwarzkopf",
  "goldwell",
  "moroccanoil",
  "kérastase",
  "kerastase",
  "redken",
  "matrix",
  "kevin murphy",
  "kevin.murphy",
  "olaplex",
  "joico",
  "paul mitchell",
  "fanola",
  "fudge",
  "sebastian",
  "wahl",
  "babyliss",
  "ghd",
  "dyson",
  "parlux",
  "jaguar",
  "salon ambience",
  "kapperskorting",
  "haarshop",
  "kappersgroothandel",
  "pro-duo",
  "salontopper",
  "headmasters",
  "salonized",
  "treatwell",
  "barberbooking",
  "1kapper",
  "optios",
  "nespresso",
  "zettle",
  "sumup",
  "mollie",
];

// Primaire trefwoorden die direct duiden op een factuur of financieel document
export const PRIMARY_INVOICE_KEYWORDS = [
  "factuur",
  "factuurnummer",
  "factuurnr",
  "nota",
  "notanummer",
  "rekening",
  "declaratie",
  "creditnota",
  "btw",
  "btw-nummer",
  "omzetbelasting",
  "te betalen",
  "totaalbedrag",
  "verschuldigd",
  "openstaand saldo",
  "betalingstermijn",
  "vervaldatum",
  "factuurbedrag",
  "invoice",
  "tax invoice",
  "bill to",
  "amount due",
  "balance due",
  "total payable",
  "vat number",
  "payment receipt",
  "transactiekosten",
  "betaaloverzicht",
  "pin-transactiekosten",
];

// Secundaire trefwoorden (verzendbevestiging, aankoop, order)
export const SECONDARY_INVOICE_KEYWORDS = [
  "orderbevestiging",
  "aankoopbewijs",
  "pakbon",
  "uw bestelling",
  "bevestiging van betaling",
  "betaling ontvangen",
  "bestelnummer",
  "afschrift",
  "transactieoverzicht",
  "levering",
  "order confirmation",
  "purchase receipt",
];

// Negatieve trefwoorden: marketing, nieuwsbrieven, acties, account notificaties
export const NEGATIVE_KEYWORDS = [
  "afmelden",
  "uitschrijven",
  "unsubscribe",
  "nieuwsbrief",
  "newsletter",
  "bekijk in de browser",
  "bekijk in browser",
  "view in browser",
  "klik hier",
  "click here",
  "aanbieding",
  "aanbiedingen",
  "kortingscode",
  "korting tot",
  "sale",
  "black friday",
  "cyber monday",
  "dagdeal",
  "dagdeals",
  "actiecode",
  "webinar",
  "blog",
  "trendcollectie",
  "exclusieve korting",
  "wachtwoord vergeten",
  "reset your password",
  "wachtwoord wijzigen",
  "verificatiecode",
  "verification code",
  "beveiligingscode",
  "inlogpoging",
  "nieuwe login",
  "privacybeleid bijgewerkt",
  "terms of service",
];

// Afzenders die wijzen op administratieve communicatie
export const SENDER_INVOICE_INDICATORS = [
  "factuur",
  "facturatie",
  "invoicing",
  "invoice",
  "billing",
  "finance",
  "administratie",
  "accounting",
  "orders",
  "boekhouding",
];

// Afzenders die wijzen op marketing of no-reply
export const SENDER_MARKETING_INDICATORS = [
  "nieuwsbrief",
  "newsletter",
  "marketing",
  "promo",
  "campaign",
  "noreply",
  "no-reply",
];

/**
 * Classificeert een e-mail razendsnel op basis van heuristieken en domein-trefwoorden.
 */
export function classifyWithHeuristics(
  input: ClassificationInput
): HeuristicClassificationResult {
  const subject = (input.subject || "").toLowerCase();
  const body = (input.body || "").toLowerCase();
  const sender = (input.sender || "").toLowerCase();
  const hasPdf = Boolean(input.pdf_flag);

  let score = 0;
  const matchedKeywords: string[] = [];
  const reasons: string[] = [];

  // 1. Onderzoek primaire factuurtrefwoorden (Subject weegt zwaarder dan Body)
  for (const kw of PRIMARY_INVOICE_KEYWORDS) {
    if (subject.includes(kw)) {
      score += 5;
      matchedKeywords.push(`onderwerp:${kw}`);
      reasons.push(`Factuurtrefwoord in onderwerp: "${kw}"`);
    } else if (body.includes(kw)) {
      score += 2;
      matchedKeywords.push(`body:${kw}`);
    }
  }

  // 2. Onderzoek secundaire factuurtrefwoorden
  for (const kw of SECONDARY_INVOICE_KEYWORDS) {
    if (subject.includes(kw)) {
      score += 3;
      matchedKeywords.push(`onderwerp:${kw}`);
      reasons.push(`Order/bevestigingstrefwoord in onderwerp: "${kw}"`);
    } else if (body.includes(kw)) {
      score += 1;
      matchedKeywords.push(`body:${kw}`);
    }
  }

  // 3. Herken salonleveranciers en merken
  let foundSalonBrand: string | null = null;
  for (const brand of SALON_BRANDS) {
    if (sender.includes(brand) || subject.includes(brand)) {
      foundSalonBrand = brand;
      score += 3;
      matchedKeywords.push(`merk:${brand}`);
      reasons.push(`Bekend salonmerk / leverancier gedetecteerd: "${brand}"`);
      break;
    }
  }

  // 4. Afzender-rol indicatoren
  for (const ind of SENDER_INVOICE_INDICATORS) {
    if (sender.includes(ind)) {
      score += 3;
      matchedKeywords.push(`afzender:${ind}`);
      reasons.push(`Facturatieafzender: "${ind}"`);
      break;
    }
  }

  // 5. PDF-bijlage bonus
  if (hasPdf) {
    // Alleen een bonus als er al enige financiële indicatie is, of een salonmerk
    if (score > 0) {
      score += 4;
      matchedKeywords.push("pdf_bijlage");
      reasons.push("PDF-bijlage aanwezig bij zakelijke mail");
    } else {
      score += 1;
      matchedKeywords.push("pdf_bijlage");
    }
  }

  // 6. Negatieve marketing/nieuwsbrief signalen
  let negativeCount = 0;
  for (const neg of NEGATIVE_KEYWORDS) {
    if (subject.includes(neg)) {
      score -= 5;
      negativeCount++;
      matchedKeywords.push(`neg_onderwerp:${neg}`);
      reasons.push(`Marketing/afmeldtrefwoord in onderwerp: "${neg}"`);
    } else if (body.includes(neg)) {
      score -= 2;
      negativeCount++;
      matchedKeywords.push(`neg_body:${neg}`);
    }
  }

  for (const ind of SENDER_MARKETING_INDICATORS) {
    if (sender.includes(ind)) {
      // Alleen aftrekken als er geen sterke factuurindicatoren zijn
      if (!subject.includes("factuur") && !subject.includes("invoice")) {
        score -= 2;
        negativeCount++;
        matchedKeywords.push(`neg_afzender:${ind}`);
      }
      break;
    }
  }

  // Verdict bepalen op basis van score
  let verdict: CheckLabel = "unsure";
  let confidence = 0.5;

  if (score >= 5) {
    verdict = "invoice";
    // Hoge score & PDF aanwezig geeft nog meer zekerheid
    if (hasPdf && (subject.includes("factuur") || subject.includes("invoice") || Boolean(foundSalonBrand))) {
      confidence = 0.98;
    } else if (hasPdf) {
      confidence = 0.92;
    } else {
      confidence = 0.85;
    }
  } else if (score <= -3 || (negativeCount >= 2 && score <= 0)) {
    verdict = "not_invoice";
    confidence = Math.min(0.95, 0.8 + Math.min(Math.abs(score) * 0.03, 0.15));
    if (reasons.length === 0) {
      reasons.push("Overwegend marketing-, nieuwsbrief- of servicecommunicatie");
    }
  } else {
    verdict = "unsure";
    confidence = 0.55;
    if (reasons.length === 0) {
      reasons.push("Onvoldoende duidelijke kenmerken om automatisch als factuur te kwalificeren");
    }
  }

  const finalReason =
    reasons.length > 0
      ? reasons.slice(0, 3).join("; ")
      : verdict === "invoice"
      ? "Factuurkenmerken gedetecteerd"
      : verdict === "not_invoice"
      ? "Geen factuurkenmerken gevonden"
      : "Gemengde signalen; vereist controle";

  return {
    verdict,
    confidence: Number(confidence.toFixed(2)),
    source: "wordlist",
    model_version: "heuristics-v1.0",
    matchedKeywords,
    reason: finalReason,
    score,
  };
}
