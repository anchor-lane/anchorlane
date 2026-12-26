export interface EnvEntry {
  key: string;
  value: string;
}

export interface ParsedEnv {
  entries: EnvEntry[];
  /** Never contain the text of a line: it may be a secret. */
  errors: { line: number; message: string }[];
}

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The platform sets these itself, so a value from a .env file is left out. */
export const PLATFORM_KEYS = ['PORT', 'NODE_EXTRA_CA_CERTS'];
/** charts/anchor-app refuses these as plain values: they come from a Secret or a platform option. */
const CHART_RESERVED = ['DATABASE_URL', 'OIDC_ISSUER_URL', 'OIDC_AUDIENCE'];

const ALWAYS_SECRET =
  /PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|CREDENTIAL|PRIVATE_?KEY|API_?KEY|ACCESS_?KEY|ENCRYPTION_?KEY|SIGNING_?KEY/i;
const LIKELY_SECRET = /(^|_)(KEY|PWD|PASS|SALT|DSN|AUTH|COOKIE|SESSION)(_|$)/i;
const URL_WITH_LOGIN = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:[^/\s@]+@/i;
const PASSWORD_IN_VALUE = /(^|[;&?\s])(password|passwd|pwd)\s*=\s*[^;&\s]/i;
/** Tokens that say what they are: GitHub, GitLab, Stripe, AWS, Slack, npm, Google, and JWTs. */
const KNOWN_TOKEN =
  /\b(gh[pousr]_\w{20}|github_pat_\w{20}|glpat-[\w-]{16}|[sr]k_(live|test)_\w{10}|A[KS]IA[0-9A-Z]{16}|xox[abprs]-[\w-]{10}|npm_\w{30}|AIza[\w-]{30}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.)/;
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/** True when the setting may not be written to Git as a plain value. */
export function mustBeSecret(key: string, value: string): boolean {
  return (
    ALWAYS_SECRET.test(key) ||
    CHART_RESERVED.includes(key) ||
    URL_WITH_LOGIN.test(value) ||
    PASSWORD_IN_VALUE.test(value) ||
    KNOWN_TOKEN.test(value) ||
    PEM.test(value)
  );
}

/** The form's suggestion; the user may change it unless mustBeSecret. */
export function looksSecret(key: string, value: string): boolean {
  return mustBeSecret(key, value) || LIKELY_SECRET.test(key);
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' };

/** Index of the closing quote, or -1. Only double quotes know the backslash. */
function closingQuote(text: string, quote: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\' && quote === '"') i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

/**
 * Reads a .env file: KEY=value, `export KEY=value`, comments, single, double and backtick quotes
 * (which may span lines). The last value of a key wins. `$OTHER` is not expanded.
 */
export function parseDotenv(text: string): ParsedEnv {
  const values = new Map<string, string>();
  const errors: ParsedEnv['errors'] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const number = i + 1;
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    const key = line
      .slice(0, eq < 0 ? undefined : eq)
      .replace(/^export\s+/, '')
      .trim();
    if (eq < 0) {
      errors.push({ line: number, message: 'has no "="' });
      continue;
    }
    if (!KEY.test(key)) {
      errors.push({
        line: number,
        message: 'the name may only have letters, digits and _',
      });
      continue;
    }
    let raw = line.slice(eq + 1).trim();
    if (raw.startsWith('-----BEGIN')) {
      // Its lines are not settings, although one that ends in "=" looks like one.
      errors.push({
        line: number,
        message: 'a key with several lines needs quotes around it',
      });
      while (i < lines.length && !lines[i].includes('-----END')) i++;
      continue;
    }
    const quote = raw[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      let end = closingQuote(raw, quote, 1);
      let last = i;
      while (end < 0 && last + 1 < lines.length) {
        last++;
        raw += `\n${lines[last]}`;
        end = closingQuote(raw, quote, 1);
      }
      if (end < 0) {
        errors.push({ line: number, message: 'the quote is not closed' });
        continue;
      }
      i = last;
      const inner = raw.slice(1, end);
      values.set(
        key,
        quote === '"'
          ? inner.replace(/\\(.)/g, (_, c) => ESCAPES[c] ?? c)
          : inner,
      );
    } else {
      values.set(key, raw.startsWith('#') ? '' : raw.split(/\s+#/)[0].trim());
    }
  }
  return {
    entries: [...values].map(([key, value]) => ({ key, value })),
    errors,
  };
}
