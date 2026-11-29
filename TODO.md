# KamiFlow Project Status & TODO

## 1. Project Overzicht
KamiFlow is een "set & forget" SaaS webapplicatie, speciaal ontwikkeld voor de beautysector (kappers, beautysalons en spa's).
In de MVP koppelt de gebruiker eenmalig zijn e-mail (Gmail of Outlook). Een achtergrondtaak controleert de mailbox periodiek met behulp van een ML- of LLM-model die op basis van het **onderwerp (subject)** en de **e-mailinhoud (body)** bepaalt of het een inkoopfactuur of salonbon betreft. 
- **Zit er een PDF-bijlage in?** Dan wordt het originele PDF-bestand direct doorgestuurd naar het upload-e-mailadres van de boekhouding (Moneybird, Exact Online, e-Boekhouden.nl, Yuki).
- **Zit er géén PDF in (HTML/tekst factuur of orderbon)?** Dan zet KamiFlow de e-mail automatisch om naar een strak PDF-bestand en stuurt dit door naar het upload-adres.
- **Buiten scope voor MVP:** Diepe regels- en bedragenparsing en XML/UBL-creatie zijn uitgesteld tot een latere fase; het boekhoudpakket doet via zijn eigen scan- en uploadmechanisme de administratieve OCR.

---

## 2. Status van Current Task: Supabase Schema Upgrade & Mollie Flow (Voltooid)

- [x] **Database-schema & TypeScript Types (`lib/database.types.ts` & `lib/types.ts`)**
  - Alle enums exact geïmplementeerd: `provider`, `subscription_status`, `plan_tier`, `checker`, `check_label`, `forward_status`.
  - Tabellen getypeerd met Supabase v2 interfaces en relaties: `profiles`, `emailconnection`, `email`, `classification`.
  - Oude typfouten zoals `clasification` en `company_adress` opgeschoond.
- [x] **Supabase Client Architectuur in Next.js 14 App Router**
  - `lib/supabase/client.ts`: Browser-client voor client components met veilige fallbacks.
  - `lib/supabase/server.ts`: Server-client met `@supabase/ssr` en cookie-based authenticatie via `next/headers`.
  - `lib/supabase/admin.ts`: Standalone service role client met `SUPABASE_SERVICE_ROLE_KEY` voor webhook-verwerking.
- [x] **Route Group `app/(app)/` & Gedeelde Zen Dashboard Layout**
  - Alle 4 ingelogde routes delen de Zen layout via `app/(app)/layout.tsx`:
    - `/dashboard`: Overzicht & KPI-kaarten
    - `/facturen`: Facturen Logboek & AI Inspectie
    - `/koppelingen`: Mailboxen & Boekhoud-upload
    - `/instellingen`: Bedrijfsgegevens & Mollie abonnement
- [x] **Pagina 1: Dashboard (`/dashboard`)**
  - Mailbox status indicatoren (`is_active` & `mailbox_last_sync`).
  - KPI-kaarten gevoed door Supabase queries: doorgestuurd deze maand (`forward_status = 'forwarded'`), wachtend/mislukt (`forward_status in ('pending', 'failed')`) en abonnementstatus (`plan_tier` + `subscription_status`).
  - Recente e-mails scan-widget (5 meest recente e-mails uit `email`).
- [x] **Pagina 2: Facturen Logboek (`/facturen`) & ML Feedback**
  - Overzichtstabel met datum, afzender, onderwerp, PDF-indicator (`pdf_flag`), forward status en meest recente AI/ML-classificatie.
  - ML Feedback loop met interactieve modal: *"Markeer als factuur"* en *"Geen factuur"*.
  - Schrijft direct naar `classification` met `source: 'user'`, `confidence: 1.0`, `model_version: 'user_manual'` en het gekozen oordeel (`verdict`), en update de e-mailstatus.
- [x] **Pagina 3: Koppelingen (`/koppelingen`)**
  - Overzicht van `emailconnection` rijen met toggle om `is_active` aan/uit te zetten en laatste synchronisatietijd.
  - Formulier om `profiles.bookkeeping_upload_email` bij te werken met e-mailvalidatie en succesmelding.
- [x] **Pagina 4: Instellingen & Abonnement (`/instellingen`)**
  - Formulier voor salonbedrijfsgegevens (`company_name`, `company_address`, `company_vat_number`, `first_name`, `last_name`).
  - Abonnementsoverzicht op basis van `plan_tier`, `subscription_status` en `current_period_end`.
  - Upgrade-knoppen per plan tier direct gekoppeld aan de Mollie checkout route.
- [x] **Mollie Subscriptions API Structuur**
  - `lib/mollie.ts`: Mollie client setup via `MOLLIE_API_KEY` en definitie van plan pricing (`free`, `starter`, `pro`, `accountant`).
  - `POST /api/mollie/checkout`: Maakt (of haalt) Mollie Customer op, slaat `mollie_customer_id` op in `profiles`, en start eerste betaling (`sequenceType: 'first'`) voor iDEAL/SEPA mandaat.
  - `POST /api/webhooks/mollie`: Verwerkt webhook, haalt betaling op, voert idempotency-check uit tegen dubbele subscriptions (`profiles.mollie_subscription_id`), maakt bij geslaagde eerste betaling een Mollie Subscription aan en werkt Supabase profiel bij via service role.

---

## 3. Wat is zojuist voltooid?
- Volledige overstap naar het nieuwe Supabase-schema (`profiles`, `emailconnection`, `email`, `classification`).
- Mollie betalings- en subscription flow gebouwd inclusief webhook idempotency.
- Gecentraliseerde `app/(app)/` route group zodat `/dashboard`, `/facturen`, `/koppelingen` en `/instellingen` dezelfde Zen Layout delen.
- **Mobile-First UI/UX Polish & Vereenvoudiging:**
  - Vaste Bottom Tab Bar op mobiel (`app/(app)/layout.tsx`) met safe-area padding voor iPhone en 4 duidelijke tabs (Overzicht, Facturen, Koppelingen, Instellingen).
  - Compacte mobiele top-header (klein logo + sync-knop; welkomstbalk verborgen op mobiel).
  - Compact 2x2 KPI grid op het dashboard (`/dashboard`) met behoud van de prominente Zen Barometer aandacht-kaart.
  - Ultra-cleane factuurkaarten in `/facturen` (links: leverancier + datum; rechts: bedrag + zachte status-pil) met native-feeling Bottom Sheet op mobiel en gecentreerde modal op desktop.
  - Twee grote duimvriendelijke knoppen in de sheet: *"Ja, is een factuur"* en *"Nee, geen factuur"*.
  - Custom `<Switch />` component (`components/ui/Switch.tsx`) in kami-600 saliegroen met vloeiende animatie (ter vervanging van alle browser-checkboxes).
  - Volledige revisie naar mensentaal i.p.v. vakjargon (*Slimme herkenning*, *Automatisch bijgehouden*, etc.).
  - Technische bundeloptimalisatie: `PLAN_PRICING` verplaatst naar `lib/plans.ts` (bundelgrootte `/instellingen` gereduceerd van 150 kB naar 4.43 kB).
- Alle 29 Vitest tests slagen en `next build` compileert 100% foutloos.

---

## 4. Welke bestanden zijn aangepast/aangemaakt?
- `lib/database.types.ts`: Nieuw schema types voor Supabase v2.
- `lib/types.ts`: Geüpdatet met database exports en helper types.
- `lib/mock-data.ts`: Mock data uitgebreid met schema-conforme objecten en mensentaal.
- `lib/plans.ts`: Standalone pakketprijzen zonder `@mollie/api-client`.
- `lib/supabase/client.ts`: Browser-client voor client-side data ophalen.
- `lib/supabase/server.ts`: Server-client met `@supabase/ssr` cookies.
- `lib/supabase/admin.ts`: Supabase service role client voor webhook updates.
- `lib/mollie.ts`: Mollie client initialisatie en re-export van plan pricing.
- `components/ui/Switch.tsx`: Herbruikbaar custom toggle switch component.
- `components/ui/modal.tsx`: Responsive modal & bottom sheet component.
- `app/api/mollie/checkout/route.ts`: Checkout API endpoint voor Mollie betalingen.
- `app/api/webhooks/mollie/route.ts`: Idempotente Mollie webhook endpoint.
- `app/(app)/layout.tsx`: Gedeelde Zen Dashboard shell met mobiele Bottom Tab Bar.
- `app/(app)/dashboard/page.tsx`: Vernieuwd dashboard met compact 2x2 KPI grid.
- `app/(app)/facturen/page.tsx`: Ultra-cleane factuurkaarten met Bottom Sheet review flow.
- `app/(app)/koppelingen/page.tsx`: Mailbox status management, Gmail & Outlook OAuth acties en ontkoppel flow.
- `lib/crypto.ts`: AES-256-GCM token encryptie en decryptie helpers met 32-byte sleutel validatie.
- `lib/oauth.ts`: OAuth base URL resolutie, redirect URI helpers en provider configuratie.
- `app/api/oauth/gmail/connect/route.ts`: Gmail OAuth autorisatie redirect met CSRF state cookie.
- `app/api/oauth/gmail/callback/route.ts`: Gmail OAuth code exchange, email extractie, versleuteling en upsert.
- `app/api/oauth/outlook/connect/route.ts`: Microsoft 365 OAuth autorisatie redirect.
- `app/api/oauth/outlook/callback/route.ts`: Microsoft 365 token exchange, Graph profile email en upsert.
- `app/api/oauth/disconnect/route.ts`: Veilige server-side mailbox ontkoppel API route.
- `__tests__/crypto.test.ts`: Vitest suite voor encryptie, decryptie, tampering en env validatie.
- `__tests__/oauth.test.ts`: Vitest suite voor OAuth routes, redirects, token exchange en CSRF beveiliging.
- `lib/tokens.ts`: Token refresh helper met verloopdetectie, Google & Microsoft token renewal, AES-256-GCM token storage, invalid_grant deactivatie en batch sync helper.
- `__tests__/tokens.test.ts`: Uitgebreide test suite (19 tests) voor token refresh flows, edge cases, foutafhandeling en database synchronisatie.
- `lib/mail/fetcher.ts`: Mailbox message fetcher met Gmail REST API en Microsoft Graph API integratie, PDF-detectie, automatische deduplicatie en database synchronisatie.
- `lib/mail/index.ts`: Re-export van mail helpers en types.
- `__tests__/mail-fetcher.test.ts`: Test suite (18 tests) voor base64 decoding, Gmail/Graph payload parsers, API calls, deduplicatie en batch sync.

---

## 5. Status van Stap 2: Google & Microsoft OAuth Koppeling + Token Encryptie (Voltooid)
- [x] **AES-256-GCM Encryptie (`lib/crypto.ts`)**
  - Veilige versleuteling (`encryptToken`, `decryptToken`) met random 12-byte IV en 16-byte GCM authentication tag.
  - Strikte validatie van `ENCRYPTION_KEY` / `APP_ENCRYPTION_KEY` (32 bytes / 64 hex karakters).
- [x] **Gmail OAuth Routes (`/api/oauth/gmail/connect` & `/api/oauth/gmail/callback`)**
  - Scopes: `gmail.readonly` en `userinfo.email` met `access_type=offline` en `prompt=consent`.
  - CSRF state beveiliging via SameSite=Lax cookie.
  - Token encryptie en upsert in `emailconnection`.
- [x] **Outlook OAuth Routes (`/api/oauth/outlook/connect` & `/api/oauth/outlook/callback`)**
  - Scopes: `offline_access User.Read Mail.Read`.
  - Microsoft Graph `/v1.0/me` email extractie, token encryptie en upsert in `emailconnection`.
- [x] **Koppelingen Pagina (`/koppelingen`)**
  - Knoppen "Gmail koppelen" en "Outlook koppelen" in header en empty state.
  - Wabi-Sabi succes- en foutmeldingen op basis van URL query parameters (`?connected=...`, `?error=...`).
  - Bevestigingsmodal voor "Ontkoppelen" en verwijdering via `/api/oauth/disconnect`.

---

## 6. Status van Stap 3: Mailbox Sync Engine & Achtergrondverwerking
- [x] **Stap 3a: Token Refresh Helper (`lib/tokens.ts`) (Voltooid)**
  - Automatische verloopdetectie (`isTokenExpired`) met configureerbare veiligheidsbuffer (standaard 5 min).
  - Provider refresh routines voor zowel Google OAuth2 als Microsoft Azure identity platform.
  - Veilige decryptie van refresh tokens en herversleuteling van nieuwe access tokens (en eventueel geroteerde Microsoft refresh tokens).
  - Automatische deactivatie (`is_active = false`) van verbindingen bij ingetrokken of verlopen autorisaties (`invalid_grant`).
  - Batch synchronisatie helper (`refreshAllExpiredConnections`) voor achtergrond cron-taken met `Promise.allSettled`.
  - 19 gerichte unit tests (`__tests__/tokens.test.ts`) die slagen (totaal test suite: 73 tests).
- [x] **Stap 3b: Mailbox Message Fetcher (`lib/mail/fetcher.ts`) (Voltooid)**
  - Ophalen van ongelezen / recente e-mails via Gmail REST API (`/users/me/messages`) en Microsoft Graph API (`/v1.0/me/messages`).
  - Automatische PDF-detectie in e-mailbijlagen (`application/pdf` en `.pdf` extensie) en extractie van bestandsnaam.
  - Recursieve payload traversal en veilige base64/base64url body decoding met fallback naar snippet.
  - Slimme deduplicatie tegen reeds bekende `provider_message_id` records in de `email` tabel om dubbele verwerking te voorkomen.
  - Automatische updates van `mailbox_last_sync` op `emailconnection`.
  - Batch synchronisatie (`syncAllActiveMailboxes`) voor achtergrondtaken met foutisolatie via `Promise.allSettled`.
  - 18 gerichte unit tests (`__tests__/mail-fetcher.test.ts`), totale testsuite telt nu 91 tests (100% slaagt).
- [x] **Stap 3c: Beveiligde Cron / Sync API Endpoint (`/api/cron/sync-mailboxes`) (Voltooid)**
  - Beveiligd Route Handler endpoint (`GET` en `POST`) in `app/api/cron/sync-mailboxes/route.ts`.
  - Herbruikbare autorisatie & query/body parsing helper in `lib/cron.ts` (`verifyCronSecret`, `extractCronOptions`).
  - Ondersteunt authenticatie via `Authorization: Bearer <CRON_SECRET>`, custom header `x-cron-secret` en URL parameter `?secret=...` of `?key=...`.
  - Timing-safe secret vergelijking via `crypto.timingSafeEqual` tegen timing attacks.
  - Uitgebreide foutafhandeling: 500 bij ontbrekende serverconfiguratie, 401 bij ongeautoriseerde verzoeken, gestructureerde 200 response met JSON rapportage en 500 bij databasefouten.
  - 17 gerichte unit- en integratietests (`__tests__/cron-sync.test.ts`), totale testsuite telt nu 108 tests (100% slaagt).

---

## 7. Status van Stap 4: Factuurclassificatie & AI/Heuristiek Engine (Voltooid)
- [x] **Heuristische Classificatie Engine (`lib/classification/heuristic.ts`)**
  - Razendsnelle tweetraps scoring op basis van onderwerp, body, afzender en PDF-aanwezigheid.
  - Uitgebreide domeinkennis voor kapsalons & beautysalons:
    - Merken en leveranciers: *Wella*, *Keune*, *L'Oréal*, *Davines*, *Schwarzkopf*, *Goldwell*, *Moroccanoil*, *Kérastase*, *Redken*, *Matrix*, *Kevin Murphy*, *Olaplex*, *Salon Ambience*, *Wahl*, *Babyliss*, *Kapperskorting*, *Haarshop*, *Salontopper*, *Treatwell*, *Salonized*, *Zettle*, *Nespresso*.
    - Primaire financiële termen (*factuur*, *factuurnummer*, *btw*, *declaratie*, *creditnota*, *nota*, *rekening*, *invoice*, *tax invoice*, *pin-transactiekosten*, *betaaloverzicht*).
    - Negatieve marketing filters (*afmelden*, *uitschrijven*, *unsubscribe*, *nieuwsbrief*, *kortingscode*, *sale*, *dagdeal*, *wachtwoord vergeten*, *inlogpoging*).
  - Gestructureerd resultaat met verdict (`invoice`, `not_invoice`, `unsure`), gewogen confidence (tot 0.98), matched keywords en menselijke toelichting (`reason`).
- [x] **LLM AI Fallback Engine (`lib/classification/llm.ts`)**
  - Integreert met lokale Ollama server (`http://127.0.0.1:11434`, standaard `nemotron-3-super:cloud` of via `OLLAMA_MODEL`) en optionele OpenAI API.
  - Vangt netwerkfouten, timeouts en JSON formatting af zonder de applicatie te laten crashen (veilige `unsure` fallback).
  - Geoptimaliseerde prompt met strikte JSON format instructies voor salonboekhouding.
- [x] **Geïntegreerde Classifier & Database Worker (`lib/classification/classifier.ts` & `lib/classification/index.ts`)**
  - Fast-path optimalisatie: zolang de heuristiek doorslaggevend is, wordt er géén onnodige LLM call gedaan (bespaart latency en tokens).
  - `classifyEmailRecord`: classificeert een `email` record, slaat de uitkomst op in de `classification` tabel, en markeert niet-facturen direct als `forward_status = 'skipped'`.
  - `classifyUnclassifiedEmails`: batch-verwerking voor openstaande e-mails met deduplicatie tegen reeds geclassificeerde records en foutisolatie.
- [x] **Beveiligde Classificatie Cron Route (`/api/cron/classify-emails`)**
  - Route handler (`GET` en `POST`) in `app/api/cron/classify-emails/route.ts`.
  - Beveiligd via `verifyCronSecret` met timing-safe checks (`Bearer`, `x-cron-secret` en `?secret=...`).
  - Configureerbare parameters (`limit`, `enableLLM`, `forceLLM`).
  - 27 gerichte unit- en integratietests (`__tests__/classification.test.ts`), totale testsuite telt nu 141 tests (100% slaagt).

---

## 8. Status van Stap 5: PDF Handling & Doorsturen naar Boekhouding (Voltooid)
- [x] **PDF Extractie & Generatie Engine (`lib/forwarding/pdf.ts`)**
  - E-mails met PDF-bijlage (`pdf_flag = true`): downloaden van de originele PDF-bijlage via Gmail REST API (inline `part.body.data` of via `/messages/{id}/attachments/{attId}`) en Microsoft Graph API (`contentBytes` of `/$value` endpoint).
  - E-mails zonder PDF (`pdf_flag = false`) of met corrupte bijlage: automatische generatie van een strakke, professionele A4 PDF via `pdf-lib` in Wabi-Sabi esthetiek (headerbalk, leveranciersmetadata-box, automatische woordafbreking en multi-page paginering).
  - HTML body sanitization (`stripHtml`) en veilige WinAnsi/Latin-1 encoding (`sanitizePdfText`).
- [x] **E-mail Verzendservice (`lib/forwarding/sender.ts`)**
  - Multi-provider verzendservice met ondersteuning voor Resend REST API (`RESEND_API_KEY`), Postmark REST API (`POSTMARK_SERVER_TOKEN`), custom injectors en veilige mock-modus (`MOCK_EMAIL_SEND = 'true'`).
  - Idempotente afhandeling en duidelijke `EmailDeliveryError` foutrapportage.
- [x] **Forwarding Orchestrator (`lib/forwarding/forwarder.ts` & `lib/forwarding/index.ts`)**
  - `forwardInvoiceEmail`: valideert salonprofiel (`profiles.bookkeeping_upload_email`), haalt/genereert PDF op, verstuurt de factuur naar de boekhouding, en werkt de databasestatus bij naar `forward_status = 'forwarded'` met `forwarded_at` timestamp.
  - Foutisolatie: bij ontbrekende boekhoud-uploadadressen of bezorgfouten wordt de status gemarkeerd als `failed` zonder de background worker te laten crashen.
  - `forwardPendingInvoices`: batchverwerking voor alle goedgekeurde facturen (`forward_status = 'pending'` en `verdict = 'invoice'`) met configureerbare limiet en `dryRun` modus.
- [x] **Beveiligde Cron Route (`/api/cron/forward-invoices`)**
  - Route handler (`GET` en `POST`) in `app/api/cron/forward-invoices/route.ts`.
  - Beveiligd via `verifyCronSecret` (`Bearer`, `x-cron-secret` en URL secret parameter).
  - Configureerbare parameters via query en POST body (`limit`, `dryRun`, `forceGeneratedPdf`).
- [x] **Testsuite & Kwaliteitsborging**
  - 26 gerichte unit- en integratietests (`__tests__/forwarding.test.ts`).
  - Totale testsuite telt nu **167 tests over 15 testbestanden** (100% slaagt).
  - `tsc --noEmit` en productiebuild slagen foutloos.

---

## 9. Status van Stap 6: Productie-integraties & End-to-End Orchestratie (Voltooid)
- [x] **Master Sync Pipeline Orchestrator (`lib/pipeline.ts`)**
  - Voert de complete flow sequentieel uit:
    1. Synchroniseren van actieve mailboxen (`syncAllActiveMailboxes`)
    2. Factuurclassificatie van onverwerkte e-mails (`classifyUnclassifiedEmails`)
    3. Doorsturen van facturen naar het boekhoudadres (`forwardPendingInvoices`)
  - Strikte foutisolatie en flexibele doorloop: `stopOnError: false` (default) rondt alle niet-afhankelijke stappen af en aggregeert fouten; `stopOnError: true` stopt direct bij fouten.
  - Uitgebreide statistieken (`totals` voor gesynchroniseerde mailboxen, nieuwe mails, geclassificeerde facturen, verzonden PDF's en fouten).
  - Volledige controle over stappen via `steps: { sync?: boolean, classify?: boolean, forward?: boolean }`.
- [x] **Master Cron Route Handler (`/api/cron/run-all`)**
  - Dynamische Next.js App Router route (`GET` en `POST`) in `app/api/cron/run-all/route.ts`.
  - Beveiligd via `verifyCronSecret` (`Bearer <CRON_SECRET>`, `x-cron-secret` header of query `?secret=...`).
  - Ondersteunt fijngranulaire parameters via query & JSON body (`limit`, `maxResults`, `bufferSeconds`, `forceRefresh`, `classifyLimit`, `enableLLM`, `forwardLimit`, `forceGeneratedPdf`, `dryRun`, `stopOnError`, `skipSync`, `skipClassify`, `skipForward`).
- [x] **CLI & Homelab Trigger Script (`scripts/trigger-pipeline.sh`)**
  - Executable bash-script voor cronjobs (`crontab -e`), systemd timers of handmatige runs.
  - Laadt `CRON_SECRET` automatisch uit omgevingsvariabelen of `.env.local`/`.env` en rapporteert geformatteerde JSON output.
- [x] **Testsuite & Kwaliteitsborging**
  - 14 gerichte unit- en integratietests (`__tests__/pipeline.test.ts`).
  - Totale testsuite telt nu **181 tests over 16 testbestanden** (100% slaagt).
  - `tsc --noEmit` en productiebuild (`next build`) slagen foutloos.

---

## 10. Status & Live Ingebruikname
- [x] Stap 1: Live Supabase Auth & Routebeveiliging
- [x] Stap 2: OAuth Koppelingen (Gmail & Outlook) + AES-256 Encryptie
- [x] Stap 3: Token Refresh Helper (3a), Mailbox Fetcher (3b), Cron Sync Route (3c)
- [x] Stap 4: Factuurclassificatie & Heuristiek / AI Engine
- [x] Stap 5: PDF Handling & Factuurverzendservice
- [x] Stap 6: Master Pipeline Orchestrator & End-to-End Runner

### Volgende operationele stappen voor Yorben:
1. **Productie-credentials instellen in Coolify:**
   - Voeg `CRON_SECRET`, `RESEND_API_KEY` (of `POSTMARK_SERVER_TOKEN`), `GOOGLE_CLIENT_ID`/`SECRET` en `AZURE_CLIENT_ID`/`SECRET` toe aan de Coolify omgevingsvariabelen van Kamiflow.
2. **Periodieke cron activeren:**
   - Externe scheduler (bijv. cron-job.org) of lokale cron configureren om periodiek `GET` of `POST` te sturen naar `http://127.0.0.1:3002/api/cron/run-all` met de `Bearer` token of via `scripts/trigger-pipeline.sh`.
