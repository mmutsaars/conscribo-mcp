export interface ConscriboMessage {
  message: string;
  code?: string;
  hint?: string;
}

export class ConscriboError extends Error {
  code: string | undefined;
  httpStatus: number;
  hint?: string;
  messages: ConscriboMessage[];
  constructor(
    message: string,
    opts: {
      code?: string | undefined;
      httpStatus: number;
      hint?: string | undefined;
      messages?: ConscriboMessage[];
    },
  ) {
    super(message);
    this.name = 'ConscriboError';
    this.code = opts.code;
    this.httpStatus = opts.httpStatus;
    if (opts.hint !== undefined) this.hint = opts.hint;
    this.messages = opts.messages ?? [];
  }
}

export class SessionHaltedError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(
      `Inloggen bij Conscribo is gestopt na fout ${code}: ${friendlyForCode(code) ?? 'inloggen mislukt'}. ` +
        'De server probeert niet opnieuw in te loggen om blokkering te voorkomen; herstart de server na het oplossen.',
    );
    this.name = 'SessionHaltedError';
    this.code = code;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseErrorBody(httpStatus: number, body: unknown): ConscriboError {
  const messages: ConscriboMessage[] = [];
  let status = httpStatus;
  if (isRecord(body)) {
    if (typeof body.status === 'number' && body.status >= 400)
      status = Math.max(status, body.status);
    const rm = body.responseMessages;
    if (isRecord(rm) && Array.isArray(rm.error)) {
      for (const e of rm.error as unknown[]) {
        if (!isRecord(e)) continue;
        const m: ConscriboMessage = { message: typeof e.message === 'string' ? e.message : '' };
        if (typeof e.code === 'string') m.code = e.code;
        if (typeof e.hint === 'string') m.hint = e.hint;
        messages.push(m);
      }
    }
  }
  const first = messages[0];
  return new ConscriboError(first?.message || `Conscribo request failed (HTTP ${status})`, {
    code: first?.code,
    httpStatus: status,
    hint: first?.hint,
    messages,
  });
}

export function isAuthError(code: string | undefined): boolean {
  return code?.startsWith('AUTH/') ?? false;
}

export function isNotAuthenticated(code: string | undefined): boolean {
  return code === 'API/NOT_AUTHENTICATED';
}

const FRIENDLY: Record<string, string> = {
  'AUTH/INVALID_USER_PASS': 'Gebruikersnaam of wachtwoord onjuist.',
  'AUTH/LOCKOUT_FROM_ACCOUNT':
    'Inloggen is tijdelijk geblokkeerd door een actie van een andere gebruiker in het account.',
  'AUTH/LOCKOUT_FROM_SYSTEM':
    'Het account is geblokkeerd door Conscribo (bijvoorbeeld verlopen account of betalingsprobleem).',
  'AUTH/LOCKOUT_TOO_MANY_ATTEMPTS':
    'Account tijdelijk geblokkeerd wegens te veel inlogpogingen; de server probeert niet opnieuw.',
  'AUTH/LOCKOUT_BUSY':
    'Conscribo is bezig met een systeemoperatie; probeer het over 60 seconden opnieuw (herstart de server).',
  'AUTH/TWOFA_FAILED': 'Tweestapsverificatiecode onjuist.',
  'AUTH/NO_TWO_FA_SUPPLIED':
    'Tweestapsverificatie is vereist maar er is geen code opgegeven; zet 2FA uit voor de API-gebruiker.',
  'AUTH/TWOFA_REQUIRED':
    'Tweestapsverificatie staat aan voor deze gebruiker; zet 2FA uit voor de API-gebruiker.',
  'AUTH/FORBIDDEN': 'Geen rechten voor deze actie in Conscribo.',
  'API/NOT_AUTHENTICATED': 'Niet ingelogd bij Conscribo (sessie verlopen).',
  'API/REQUIRED_ELEMENT_MISSING': 'Een verplicht veld ontbreekt in het verzoek.',
  'API/INVALID_ARGUMENTS': 'Ongeldige parameters in het verzoek.',
  'API/INVALID_ARGUMENT': 'Ongeldige parameter in het verzoek.',
  'API/OPTION_NOT_ALLOWED': 'Deze optie is niet toegestaan.',
  'API/UNEXPECTED_ERROR': 'Onverwachte fout in Conscribo.',
  'HTTP/INVALID_RESPONSE': 'Ongeldig (niet-JSON) antwoord van Conscribo.',
  'RELATIONS/NO_RELATION_ADMIN': 'Dit account heeft geen relatiebeheer-rechten.',
  'RELATIONS/EXCEPTION': 'Fout bij het verwerken van relaties.',
  'RELATIONS/FIELD_DEFINITION_NOT_FOUND': 'Veldomschrijving niet gevonden.',
  'RELATIONS/FIELD_READ_ONLY': 'Dit veld is alleen-lezen.',
  'RELATIONS/GROUPS': 'Fout met relatiegroepen.',
  'RELATIONS/INVALID_KEY': 'Ongeldige veldsleutel.',
  'RELATIONS/INVALID_VALUE': 'Ongeldige veldwaarde.',
  'RELATIONS/NOT_FOUND': 'Relatie niet gevonden.',
  'RELATION/NOT_FOUND': 'Relatie niet gevonden.',
  'VAT/NO_VAT_ADMIN': 'Dit account heeft geen btw-administratie.',
  'VAT/NOT_ENABLED': 'Btw is niet ingeschakeld voor dit account.',
  'VAT/VATAMOUNT_EXCEPTION': 'Het btw-bedrag klopt niet.',
  'VAT/VATGROUP_NOT_FOUND': 'Btw-groep niet gevonden.',
  'ACCOUNTING_PERIOD/READONLY': 'De boekhoudperiode is afgesloten (alleen-lezen).',
  'DECLARATION_MESSAGE/INVALID_ARGUMENTS': 'Ongeldige parameters voor de aangifte.',
  'DECLARATION_MESSAGE/UNSUPPORTED': 'Dit aangiftetype wordt niet ondersteund.',
  'FIN_ACCOUNT/NOT_AVAILABLE': 'Grootboekrekening is niet beschikbaar.',
  'FIN_ACCOUNT/NOT_FOUND': 'Grootboekrekening niet gevonden.',
  'INVOICE/INVALID_EXPIRY_DATE': 'Ongeldige vervaldatum van de factuur.',
  'INVOICE/INVOICE_NR_IN_USE': 'Factuurnummer is al in gebruik.',
  'INVOICE/PRODUCT': 'Fout met een product op de factuur.',
  'INVOICE/ROW_CANNOT_OVERRIDE_VALUE': 'Deze factuurregel mag niet overschreven worden.',
  'TRANSACTION/MULTIPLE_OPEN_ROWS': 'Transactie heeft meerdere openstaande regels.',
  'TRANSACTION/NOT_FOUND': 'Transactie niet gevonden.',
};

function friendlyForCode(code: string): string | undefined {
  return FRIENDLY[code];
}

export function friendlyMessage(err: ConscriboError): string {
  const known = err.code === undefined ? undefined : FRIENDLY[err.code];
  if (known !== undefined) return known;
  return err.hint ? `${err.message} (${err.hint})` : err.message;
}
