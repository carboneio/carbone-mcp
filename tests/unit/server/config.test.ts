import { describe, test, expect, afterEach, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOOL_NAMES } from '../../../src/tools/toolNames.js';
import { loadConfig } from '../../../src/server/config.js';
import { CarboneClient } from '../../../src/carbone/client.js';

afterEach(() => vi.unstubAllEnvs());

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Set the minimum env required for a valid stdio config. */
function stubStdio(apiKey = 'test-key') {
  vi.stubEnv('MCP_TRANSPORT', 'stdio');
  vi.stubEnv('CARBONE_API_KEY', apiKey);
  vi.stubEnv('CARBONE_BASE_URL', CarboneClient.CLOUD_API_URL);
}

/** Set the minimum env required for a valid http config. */
function stubHttp(apiKey = '') {
  vi.stubEnv('MCP_TRANSPORT', 'http');
  vi.stubEnv('CARBONE_API_KEY', apiKey);
  vi.stubEnv('CARBONE_BASE_URL', CarboneClient.CLOUD_API_URL);
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('loadConfig', () => {

  // ── API key validation ───────────────────────────────────────────────────

  describe('CARBONE_API_KEY validation', () => {
    test('throws in stdio mode when CARBONE_API_KEY is missing (cloud API)', () => {
      vi.stubEnv('MCP_TRANSPORT', 'stdio');
      vi.stubEnv('CARBONE_API_KEY', '');
      vi.stubEnv('CARBONE_BASE_URL', CarboneClient.CLOUD_API_URL);

      expect(() => loadConfig()).toThrow('CARBONE_API_KEY environment variable is required');
    });

    test('throws in stdio mode when CARBONE_API_KEY is empty string (cloud API)', () => {
      stubStdio('');
      expect(() => loadConfig()).toThrow('CARBONE_API_KEY environment variable is required');
    });

    test('does NOT throw in http mode when CARBONE_API_KEY is missing (cloud API)', () => {
      stubHttp('');
      expect(() => loadConfig()).not.toThrow();
    });

    test('does NOT throw in http mode when CARBONE_API_KEY is empty string (cloud API)', () => {
      stubHttp('');
      expect(() => loadConfig()).not.toThrow();
    });

    test('succeeds in http mode when CARBONE_API_KEY is set', () => {
      stubHttp('my-key');
      const config = loadConfig();
      expect(config.carboneApiKey).toBe('my-key');
    });

    test('succeeds in stdio mode when CARBONE_API_KEY is set', () => {
      stubStdio('my-key');
      const config = loadConfig();
      expect(config.carboneApiKey).toBe('my-key');
    });

    test('does NOT throw in stdio mode with custom CARBONE_BASE_URL and no key (on-premise)', () => {
      vi.stubEnv('MCP_TRANSPORT', 'stdio');
      vi.stubEnv('CARBONE_API_KEY', '');
      vi.stubEnv('CARBONE_BASE_URL', 'https://carbone.my-company.com');
      expect(() => loadConfig()).not.toThrow();
    });

    test('does NOT throw in http mode with custom CARBONE_BASE_URL and no key (on-premise)', () => {
      vi.stubEnv('MCP_TRANSPORT', 'http');
      vi.stubEnv('CARBONE_API_KEY', '');
      vi.stubEnv('CARBONE_BASE_URL', 'https://carbone.my-company.com');
      expect(() => loadConfig()).not.toThrow();
    });

    test('error message mentions HTTP mode and Bearer token as alternative', () => {
      stubStdio('');
      expect(() => loadConfig()).toThrow('Authorization: Bearer');
    });
  });

  // ── MCP_TRANSPORT ────────────────────────────────────────────────────────

  describe('MCP_TRANSPORT', () => {
    test('defaults to stdio when not set', () => {
      vi.stubEnv('MCP_TRANSPORT', '');
      vi.stubEnv('CARBONE_API_KEY', 'key');
      vi.stubEnv('CARBONE_BASE_URL', CarboneClient.CLOUD_API_URL);
      // Empty string falls through to the default → 'stdio'
      // But '' !== 'stdio' && '' !== 'http' → throws invalid transport
      expect(() => loadConfig()).toThrow('Invalid MCP_TRANSPORT');
    });

    test('accepts stdio', () => {
      stubStdio();
      expect(loadConfig().transport).toBe('stdio');
    });

    test('accepts http', () => {
      stubHttp();
      expect(loadConfig().transport).toBe('http');
    });

    test('throws for an invalid transport value', () => {
      vi.stubEnv('MCP_TRANSPORT', 'websocket');
      vi.stubEnv('CARBONE_API_KEY', 'key');
      expect(() => loadConfig()).toThrow('Invalid MCP_TRANSPORT value "websocket"');
    });
  });

  // ── MCP_PATH ─────────────────────────────────────────────────────────────

  describe('MCP_PATH', () => {
    test('defaults to "/" when not set', () => {
      stubStdio();
      expect(loadConfig().mcpPath).toBe('/');
    });

    test('accepts a valid custom path', () => {
      stubStdio();
      vi.stubEnv('MCP_PATH', '/mcp');
      expect(loadConfig().mcpPath).toBe('/mcp');
    });

    test('throws when MCP_PATH does not start with "/"', () => {
      stubStdio();
      vi.stubEnv('MCP_PATH', 'mcp');
      expect(() => loadConfig()).toThrow('Must start with "/"');
    });

    test('throws when MCP_PATH is "/health" (reserved)', () => {
      stubStdio();
      vi.stubEnv('MCP_PATH', '/health');
      expect(() => loadConfig()).toThrow('reserved for the health check endpoint');
    });
  });

  // ── Numeric env vars (parsePositiveInt) ──────────────────────────────────

  describe('parsePositiveInt', () => {
    test('uses fallback when CARBONE_TIMEOUT is not set', () => {
      stubStdio();
      expect(loadConfig().timeout).toBe(60_000);
    });

    test('parses a valid CARBONE_TIMEOUT', () => {
      stubStdio();
      vi.stubEnv('CARBONE_TIMEOUT', '30000');
      expect(loadConfig().timeout).toBe(30_000);
    });

    test('throws for a non-numeric CARBONE_TIMEOUT', () => {
      stubStdio();
      vi.stubEnv('CARBONE_TIMEOUT', 'fast');
      expect(() => loadConfig()).toThrow('Invalid CARBONE_TIMEOUT value "fast"');
    });

    test('throws for a zero CARBONE_TIMEOUT', () => {
      stubStdio();
      vi.stubEnv('CARBONE_TIMEOUT', '0');
      expect(() => loadConfig()).toThrow('Invalid CARBONE_TIMEOUT value "0"');
    });

    test('throws for a negative MCP_PORT', () => {
      stubStdio();
      vi.stubEnv('MCP_PORT', '-1');
      expect(() => loadConfig()).toThrow('Invalid MCP_PORT value "-1"');
    });

    test('uses fallback when MCP_PORT is not set', () => {
      stubStdio();
      expect(loadConfig().port).toBe(3000);
    });

    test('uses fallback when MCP_MAX_BODY_BYTES is not set', () => {
      stubStdio();
      expect(loadConfig().maxBodyBytes).toBe(60 * 1024 * 1024);
    });

    test('parses a valid MCP_MAX_BODY_BYTES', () => {
      stubStdio();
      vi.stubEnv('MCP_MAX_BODY_BYTES', '5242880');
      expect(loadConfig().maxBodyBytes).toBe(5_242_880);
    });

    test('uses fallback (100 MB) when CARBONE_MAX_FILE_BYTES is not set', () => {
      stubStdio();
      expect(loadConfig().maxFileBytes).toBe(100 * 1024 * 1024);
    });

    test('parses a valid CARBONE_MAX_FILE_BYTES', () => {
      stubStdio();
      vi.stubEnv('CARBONE_MAX_FILE_BYTES', '5242880');
      expect(loadConfig().maxFileBytes).toBe(5_242_880);
    });

    test('throws for a non-positive CARBONE_MAX_FILE_BYTES', () => {
      stubStdio();
      vi.stubEnv('CARBONE_MAX_FILE_BYTES', '0');
      expect(() => loadConfig()).toThrow('Invalid CARBONE_MAX_FILE_BYTES');
    });
  });

  // ── Returned config shape ─────────────────────────────────────────────────

  describe('returned config', () => {
    test('returns all fields with correct defaults', () => {
      stubStdio('my-key');
      const config = loadConfig();
      expect(config).toMatchObject({
        carboneApiKey: 'my-key',
        carboneBaseUrl: CarboneClient.CLOUD_API_URL,
        timeout: 60_000,
        transport: 'stdio',
        port: 3000,
        mcpPath: '/',
        maxBodyBytes: 60 * 1024 * 1024,
        maxFileBytes: 100 * 1024 * 1024,
        requireClientAuth: false,
        // SSRF guard is on by default: user-supplied URLs may not reach private/internal addresses.
        allowPrivateNetwork: false,
      });
    });

    test('carboneApiKey is undefined when empty string is provided', () => {
      vi.stubEnv('MCP_TRANSPORT', 'http');
      vi.stubEnv('CARBONE_API_KEY', '');
      vi.stubEnv('CARBONE_BASE_URL', CarboneClient.CLOUD_API_URL);
      expect(loadConfig().carboneApiKey).toBeUndefined();
    });

    test('carboneBaseUrl uses CARBONE_BASE_URL env var', () => {
      vi.stubEnv('MCP_TRANSPORT', 'http');
      vi.stubEnv('CARBONE_API_KEY', '');
      vi.stubEnv('CARBONE_BASE_URL', 'https://carbone.my-company.com');
      expect(loadConfig().carboneBaseUrl).toBe('https://carbone.my-company.com');
    });
  });

  // ── CARBONE_REQUIRE_CLIENT_AUTH_HEADER ───────────────────────────────────
  describe('CARBONE_REQUIRE_CLIENT_AUTH_HEADER', () => {
    test('defaults to false when not set', () => {
      stubStdio();
      expect(loadConfig().requireClientAuth).toBe(false);
    });

    test('parses "true"', () => {
      stubHttp();
      vi.stubEnv('CARBONE_REQUIRE_CLIENT_AUTH_HEADER', 'true');
      expect(loadConfig().requireClientAuth).toBe(true);
    });

    test('parses "false"', () => {
      stubHttp();
      vi.stubEnv('CARBONE_REQUIRE_CLIENT_AUTH_HEADER', 'false');
      expect(loadConfig().requireClientAuth).toBe(false);
    });

    test('throws on a non-boolean value', () => {
      stubHttp();
      vi.stubEnv('CARBONE_REQUIRE_CLIENT_AUTH_HEADER', 'yes');
      expect(() => loadConfig()).toThrow('Invalid CARBONE_REQUIRE_CLIENT_AUTH_HEADER value "yes"');
    });
  });

  // ── MCP_ALLOWED_ORIGINS ──────────────────────────────────────────────────
  describe('MCP_ALLOWED_ORIGINS', () => {
    test.each([undefined, '', ' , ,, '])('defaults to no extra hostnames when %j', (value) => {
      stubHttp();
      vi.stubEnv('MCP_ALLOWED_ORIGINS', value);
      expect(loadConfig().allowedOriginHostnames).toEqual([]);
    });

    test('trims, lowercases and drops empty entries', () => {
      stubHttp();
      vi.stubEnv('MCP_ALLOWED_ORIGINS', ' App.Example.com, ,localhost,[FD00::1] ,');
      expect(loadConfig().allowedOriginHostnames).toEqual(['app.example.com', 'localhost', '[fd00::1]']);
    });

    test('accepts the browser-extension forms: "<scheme>://*" and a bare extension ID', () => {
      stubHttp();
      vi.stubEnv('MCP_ALLOWED_ORIGINS', 'MOZ-EXTENSION://*,abcdefghijklmnopabcdefghijklmnop');
      expect(loadConfig().allowedOriginHostnames).toEqual(['moz-extension://*', 'abcdefghijklmnopabcdefghijklmnop']);
    });

    // Each of these could never equal a browser Origin's hostname, so it would silently 403 every browser client.
    test.each([
      'https://app.example.com', // full origin
      'app.example.com:8080',    // port
      'app.example.com/mcp',     // path
      '*.example.com',           // no wildcard support
      '*',                       // no allow-all
      'https://*',               // the SDK never honours http(s)://*
      '127.1',                   // not in the normalized form browsers send
    ])('throws a clear error for "%s"', (entry) => {
      stubHttp();
      vi.stubEnv('MCP_ALLOWED_ORIGINS', `localhost,${entry}`);
      expect(() => loadConfig()).toThrow(
        `Invalid MCP_ALLOWED_ORIGINS entry "${entry}". Must be a hostname without scheme, port, path or wildcard`
      );
    });
  });

  // ── MCP_ENABLED_TOOLS ──────────────────────────────────────────────────
  describe('MCP_ENABLED_TOOLS', () => {
    // compose.yml passes it empty when unset: empty must serve every tool, never none.
    test.each([undefined, '', ' , ,, '])('serves every tool when %j', (value) => {
      stubStdio();
      vi.stubEnv('MCP_ENABLED_TOOLS', value);
      expect(loadConfig().disabledTools).toEqual(new Set());
    });

    test('leaves out every tool not listed: one a later version adds stays off', () => {
      stubHttp();
      vi.stubEnv('MCP_ENABLED_TOOLS', ' render_document,list_templates , ,inspect_template,render_document,');
      const enabled = new Set(['render_document', 'list_templates', 'inspect_template', 'get_capabilities']);
      expect(loadConfig().disabledTools).toEqual(new Set(TOOL_NAMES.filter((tool) => !enabled.has(tool))));
    });

    test('listing every tool leaves none out; get_render_result is a valid name on stdio too (it only exists over HTTP)', () => {
      stubStdio();
      vi.stubEnv('MCP_ENABLED_TOOLS', TOOL_NAMES.join(','));
      expect(loadConfig().disabledTools).toEqual(new Set());
      vi.stubEnv('MCP_ENABLED_TOOLS', 'get_render_result');
      expect(loadConfig().disabledTools.has('get_render_result' as never)).toBe(false);
    });

    test('get_capabilities is always served, listed or not', () => {
      stubStdio();
      vi.stubEnv('MCP_ENABLED_TOOLS', 'list_tags');
      expect(loadConfig().disabledTools.has('get_capabilities' as never)).toBe(false);
      vi.stubEnv('MCP_ENABLED_TOOLS', 'get_capabilities');
      expect(loadConfig().disabledTools.size).toBe(TOOL_NAMES.length - 1);
    });

    // A typo must never turn a tool off without notice: the server does not start.
    test.each(['render_documnet', 'Render_Document'])('refuses the unknown name "%s", listing the valid ones', (entry) => {
      stubStdio();
      vi.stubEnv('MCP_ENABLED_TOOLS', `list_tags,${entry}`);
      expect(() => loadConfig()).toThrow(new RegExp(`unknown tool "${entry}".*valid: convert_document`));
    });

    test('the error shows invisible characters, and stays under the 300 characters a log value keeps', () => {
      stubStdio();
      vi.stubEnv('MCP_ENABLED_TOOLS', `list\u200btags,${'x'.repeat(500)}`);
      expect(() => loadConfig()).toThrow('unknown tool "list\\u200btags"');
      vi.stubEnv('MCP_ENABLED_TOOLS', 'x'.repeat(500));
      const error = (() => { try { loadConfig(); } catch (e) { return (e as Error).message; } })()!;
      expect(error).toMatch(/^MCP_ENABLED_TOOLS: unknown tool "x{7}\.\.\." \(valid: convert_document,.*,find_template_examples\)$/);
      expect(error.length).toBeLessThan(300);
    });
  });

  // ── MCP_OPENAI_APPS_CHALLENGE ────────────────────────────────────────────
  describe('MCP_OPENAI_APPS_CHALLENGE', () => {
    test.each([undefined, '', '   '])('is unset when %j', (value) => {
      stubHttp();
      vi.stubEnv('MCP_OPENAI_APPS_CHALLENGE', value);
      expect(loadConfig().openAiAppsChallenge).toBeUndefined();
    });

    test('keeps the token, trimmed', () => {
      stubHttp();
      vi.stubEnv('MCP_OPENAI_APPS_CHALLENGE', '  tok-123_ABC\n');
      expect(loadConfig().openAiAppsChallenge).toBe('tok-123_ABC');
    });

    test('rejects a value with spaces inside', () => {
      stubHttp();
      vi.stubEnv('MCP_OPENAI_APPS_CHALLENGE', 'tok 123');
      expect(() => loadConfig()).toThrow('Invalid MCP_OPENAI_APPS_CHALLENGE value');
    });
  });

  // ── MCP_MUSE_CHALLENGE ───────────────────────────────────────────────────
  describe('MCP_MUSE_CHALLENGE', () => {
    test.each([undefined, '', '   ', 'muse-challenge='])('is unset when %j', (value) => {
      stubHttp();
      vi.stubEnv('MCP_MUSE_CHALLENGE', value);
      expect(loadConfig().museChallenge).toBeUndefined();
    });

    test('keeps the token, trimmed', () => {
      stubHttp();
      vi.stubEnv('MCP_MUSE_CHALLENGE', '  0ad5fed1b48f\n');
      expect(loadConfig().museChallenge).toBe('0ad5fed1b48f');
    });

    test('accepts the whole file contents Meta shows', () => {
      stubHttp();
      vi.stubEnv('MCP_MUSE_CHALLENGE', 'muse-challenge=0ad5fed1b48f');
      expect(loadConfig().museChallenge).toBe('0ad5fed1b48f');
    });

    test.each(['tok 123', 'tok/123', '..', '../tok', 'tok.1', 'tok%2F', 'https://mcp.example.test/.well-known/muse-challenge/tok'])(
      'rejects %j, which cannot be a path segment', (value) => {
        stubHttp();
        vi.stubEnv('MCP_MUSE_CHALLENGE', value);
        expect(() => loadConfig()).toThrow('Invalid MCP_MUSE_CHALLENGE value');
      });
  });
});

// ─── OAuth mode (MCP_OAUTH_* and MCP_RESOURCE_URL) ──────────────────────────

describe('loadConfig: OAuth mode', () => {
  const OAUTH_ENV = {
    MCP_OAUTH_CLIENT_ID: 'mcp-server',
    MCP_OAUTH_CLIENT_SECRET: 'server-secret',
    MCP_RESOURCE_URL: 'https://mcp.example.test',
  };

  /** HTTP, no server key, MCP_PATH "/" (the hosted setup), and the given OAuth variables (all others unset). */
  function stubOAuth(env: Partial<Record<'MCP_OAUTH_ISSUER' | keyof typeof OAUTH_ENV, string>> = OAUTH_ENV) {
    stubHttp('');
    vi.stubEnv('MCP_PATH', '/');
    for (const name of ['MCP_OAUTH_ISSUER', ...Object.keys(OAUTH_ENV)]) vi.stubEnv(name, '');
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  }

  test('API-key mode (default): no OAuth variable, no oauth config, nothing new required', () => {
    stubOAuth({});
    const config = loadConfig();
    expect(config.oauth).toBeUndefined();
    expect(config.requireClientAuth).toBe(false);
  });

  test('all set: OAuth mode with the default issuer, and client auth forced', () => {
    stubOAuth();
    const config = loadConfig();
    expect(config.oauth).toEqual({
      issuer: 'https://account.carbone.io', clientId: 'mcp-server', clientSecret: 'server-secret', resourceUrl: 'https://mcp.example.test',
    });
    expect(config.requireClientAuth).toBe(true);
  });

  test('MCP_OAUTH_ISSUER overrides the issuer', () => {
    stubOAuth({ ...OAUTH_ENV, MCP_OAUTH_ISSUER: 'https://auth.example.test' });
    expect(loadConfig().oauth?.issuer).toBe('https://auth.example.test');
  });

  test.each([
    [{ MCP_OAUTH_CLIENT_ID: 'id' }, 'set MCP_OAUTH_CLIENT_SECRET, MCP_RESOURCE_URL,'],
    [{ MCP_OAUTH_CLIENT_ID: 'id', MCP_OAUTH_CLIENT_SECRET: 's' }, 'set MCP_RESOURCE_URL,'],
    [{ MCP_RESOURCE_URL: 'https://mcp.example.test' }, 'set MCP_OAUTH_CLIENT_ID, MCP_OAUTH_CLIENT_SECRET,'],
    [{ MCP_OAUTH_ISSUER: 'https://auth.example.test' }, 'set MCP_OAUTH_CLIENT_ID, MCP_OAUTH_CLIENT_SECRET, MCP_RESOURCE_URL,'],
  ])('a partial set %j is a startup error naming what is missing, never API-key mode', (env, missing) => {
    stubOAuth(env);
    expect(() => loadConfig()).toThrow(`OAuth mode is partially configured: ${missing}`);
  });

  test('refuses to start with CARBONE_API_KEY set: no server key in OAuth mode', () => {
    stubOAuth();
    vi.stubEnv('CARBONE_API_KEY', 'server-key');
    expect(() => loadConfig()).toThrow('CARBONE_API_KEY must not be set in OAuth mode');
  });

  test('refuses the stdio transport', () => {
    stubOAuth();
    vi.stubEnv('MCP_TRANSPORT', 'stdio');
    vi.stubEnv('CARBONE_BASE_URL', 'https://carbone.example.test');
    expect(() => loadConfig()).toThrow('OAuth mode (MCP_OAUTH_* variables) is for the HTTP transport');
  });

  test.each([
    'http://auth.example.test',
    'not a url',
    'https://user:pw@auth.example.test',
    // Endpoints are built from the origin, so a path would be dropped silently
    'https://auth.example.test/tenant',
    // Advertised as is: a client would refuse the server's own issuer "https://auth.example.test" (RFC 8414 §3.3)
    'https://auth.example.test/',
    'https://Auth.Example.test',
    'https://auth.example.test?x=1',
    'https://auth.example.test#f',
  ])('refuses an issuer that is not an https origin written canonically: %s', (issuer) => {
    stubOAuth({ ...OAUTH_ENV, MCP_OAUTH_ISSUER: issuer });
    expect(() => loadConfig()).toThrow(`Invalid MCP_OAUTH_ISSUER value "${issuer}". Must be an https origin without a path or trailing slash`);
  });


  // ── (a) D2: the resource is the URL clients connect to ───────────────────

  test('an origin-only resource with MCP_PATH "/" is accepted', () => {
    stubOAuth();
    expect(loadConfig().oauth?.resourceUrl).toBe('https://mcp.example.test');
  });

  test('a resource with a path matching MCP_PATH is accepted', () => {
    stubOAuth({ ...OAUTH_ENV, MCP_RESOURCE_URL: 'https://mcp.example.test/mcp' });
    vi.stubEnv('MCP_PATH', '/mcp');
    expect(loadConfig().oauth?.resourceUrl).toBe('https://mcp.example.test/mcp');
  });

  test.each([
    ['https://mcp.example.test/mcp', '/', 'MCP_RESOURCE_URL path "/mcp" must equal MCP_PATH "/"'],
    ['https://mcp.example.test', '/mcp', 'MCP_RESOURCE_URL path "/" must equal MCP_PATH "/mcp"'],
  ])('a resource %s with MCP_PATH %s is a startup error naming both', (resource, mcpPath, message) => {
    stubOAuth({ ...OAUTH_ENV, MCP_RESOURCE_URL: resource });
    vi.stubEnv('MCP_PATH', mcpPath);
    expect(() => loadConfig()).toThrow(message);
  });

  test.each([
    ['https://mcp.example.test/', 'https://mcp.example.test'],       // trailing slash on an origin
    ['https://MCP.example.test', 'https://mcp.example.test'],        // not lowercased
    ['https://mcp.example.test:443', 'https://mcp.example.test'],    // default port
    ['https://mcp.example.test/a/../mcp', 'https://mcp.example.test/mcp'], // path not normalized
  ])('a non-canonical resource %s is refused, naming the canonical form', (resource, canonical) => {
    stubOAuth({ ...OAUTH_ENV, MCP_RESOURCE_URL: resource });
    expect(() => loadConfig()).toThrow(`Write it in canonical form: "${canonical}"`);
  });

  test.each([
    'https://mcp.example.test?x=1',
    'https://mcp.example.test/?',
    'https://mcp.example.test#frag',
    'https://user:pw@mcp.example.test',
    'http://mcp.example.test',
  ])('%s is refused (https, no query, fragment or credentials)', (resource) => {
    stubOAuth({ ...OAUTH_ENV, MCP_RESOURCE_URL: resource });
    expect(() => loadConfig()).toThrow('Must be an https URL without query, fragment or credentials');
  });

  test('http is accepted on a loopback host (local testing)', () => {
    stubOAuth({ ...OAUTH_ENV, MCP_RESOURCE_URL: 'http://localhost:3000' });
    expect(loadConfig().oauth?.resourceUrl).toBe('http://localhost:3000');
  });

  test('a resource that is not a URL is refused', () => {
    stubOAuth({ ...OAUTH_ENV, MCP_RESOURCE_URL: 'mcp.example.test' });
    expect(() => loadConfig()).toThrow('Invalid MCP_RESOURCE_URL value "mcp.example.test". Must be an absolute URL');
  });
});

// ─── Upload URLs (MCP_TICKET_SECRET) ─────────────────────────────────────────

describe('loadConfig: upload URLs', () => {
  const SECRET = Buffer.alloc(32, 3).toString('base64');

  function stubUploads(env: Record<string, string>) {
    stubHttp('');
    vi.stubEnv('MCP_PATH', '/mcp');
    for (const name of ['MCP_TICKET_SECRET', 'MCP_PUBLIC_URL', 'MCP_OAUTH_ISSUER', 'MCP_OAUTH_CLIENT_ID', 'MCP_OAUTH_CLIENT_SECRET', 'MCP_RESOURCE_URL']) vi.stubEnv(name, '');
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  }

  test('off by default', () => {
    stubUploads({});
    expect(loadConfig().tickets).toBeUndefined();
  });

  test('API-key mode: the secret and MCP_PUBLIC_URL', () => {
    stubUploads({ MCP_TICKET_SECRET: SECRET, MCP_PUBLIC_URL: 'https://mcp.example.test' });
    expect(loadConfig().tickets).toEqual({ secret: Buffer.alloc(32, 3), publicUrl: 'https://mcp.example.test' });
  });

  test('OAuth mode: the public URL defaults to the origin of MCP_RESOURCE_URL', () => {
    stubUploads({
      MCP_TICKET_SECRET: SECRET, MCP_PATH: '/', MCP_OAUTH_CLIENT_ID: 'c', MCP_OAUTH_CLIENT_SECRET: 's', MCP_RESOURCE_URL: 'https://mcp.example.test',
    });
    expect(loadConfig().tickets?.publicUrl).toBe('https://mcp.example.test');
  });

  test('refused: no public URL, a public URL with a path, stdio, MCP_PATH /upload, a short secret', () => {
    stubUploads({ MCP_TICKET_SECRET: SECRET });
    expect(() => loadConfig()).toThrow(/set MCP_PUBLIC_URL/);
    stubUploads({ MCP_TICKET_SECRET: SECRET, MCP_PUBLIC_URL: 'https://mcp.example.test/base' });
    expect(() => loadConfig()).toThrow(/Invalid MCP_PUBLIC_URL/);
    stubUploads({ MCP_TICKET_SECRET: SECRET, MCP_PUBLIC_URL: 'http://mcp.example.test' });
    expect(() => loadConfig()).toThrow(/Invalid MCP_PUBLIC_URL/);
    stubUploads({ MCP_TICKET_SECRET: SECRET, MCP_PUBLIC_URL: 'https://mcp.example.test', MCP_PATH: '/upload' });
    expect(() => loadConfig()).toThrow(/MCP_PATH "\/upload" is reserved for upload URLs and async renders/);
    stubUploads({ MCP_TICKET_SECRET: 'c2hvcnQ=', MCP_PUBLIC_URL: 'https://mcp.example.test' });
    expect(() => loadConfig()).toThrow(/openssl rand -base64 32/);
    stubStdio();
    vi.stubEnv('MCP_TICKET_SECRET', SECRET);
    expect(() => loadConfig()).toThrow(/for the HTTP transport/);
  });
});

// ─── Async renders (MCP_S3_*) ────────────────────────────────────────────────

describe('loadConfig: async renders', () => {
  const S3 = {
    MCP_S3_ENDPOINT: 'https://s3.example.test', MCP_S3_REGION: 'eu-west-1', MCP_S3_BUCKET: 'mcp-jobs',
    MCP_S3_ACCESS_KEY_ID: 'AK', MCP_S3_SECRET_ACCESS_KEY: 'SK',
  };

  function stubAsync(env: Record<string, string>) {
    stubHttp('');
    vi.stubEnv('MCP_PATH', '/mcp');
    for (const name of ['MCP_TICKET_SECRET', 'MCP_PUBLIC_URL', 'MCP_OAUTH_ISSUER', 'MCP_OAUTH_CLIENT_ID', 'MCP_OAUTH_CLIENT_SECRET', 'MCP_RESOURCE_URL', 'MCP_JOBS_DIR', 'MCP_FILES_URL', ...Object.keys(S3)]) vi.stubEnv(name, '');
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  }
  const TICKETS = { MCP_TICKET_SECRET: Buffer.alloc(32, 3).toString('base64'), MCP_PUBLIC_URL: 'https://mcp.example.test' };

  test('off without MCP_S3_*; on with all of them and the ticket secret', () => {
    stubAsync(TICKETS);
    expect(loadConfig().jobStore).toBeUndefined();
    stubAsync({ ...TICKETS, ...S3 });
    expect(loadConfig().jobStore).toEqual({ endpoint: 'https://s3.example.test', region: 'eu-west-1', bucket: 'mcp-jobs', accessKeyId: 'AK', secretAccessKey: 'SK' });
  });

  test('refused: some MCP_S3_* only, no ticket secret, an endpoint that is no https origin, a bad bucket, MCP_PATH /webhook', () => {
    stubAsync({ ...TICKETS, MCP_S3_BUCKET: 'mcp-jobs' });
    expect(() => loadConfig()).toThrow(/partially configured: set MCP_S3_ENDPOINT, MCP_S3_REGION, MCP_S3_ACCESS_KEY_ID, MCP_S3_SECRET_ACCESS_KEY/);
    stubAsync(S3);
    expect(() => loadConfig()).toThrow(/need MCP_TICKET_SECRET/);
    stubAsync({ ...TICKETS, ...S3, MCP_S3_ENDPOINT: 'http://s3.example.test' });
    expect(() => loadConfig()).toThrow(/Invalid MCP_S3_ENDPOINT/);
    stubAsync({ ...TICKETS, ...S3, MCP_S3_ENDPOINT: 'https://s3.example.test/path' });
    expect(() => loadConfig()).toThrow(/Invalid MCP_S3_ENDPOINT/);
    stubAsync({ ...TICKETS, ...S3, MCP_S3_BUCKET: 'Bad_Bucket' });
    expect(() => loadConfig()).toThrow(/Invalid MCP_S3_BUCKET/);
    stubAsync({ ...TICKETS, ...S3, MCP_PATH: '/webhook' });
    expect(() => loadConfig()).toThrow(/reserved for upload URLs and async renders/);
  });

  test('MCP_JOBS_DIR: an existing, writable, absolute directory, with the ticket secret, and not with MCP_S3_*', () => {
    const dir = tmpdir();
    stubAsync({ ...TICKETS, MCP_JOBS_DIR: dir });
    expect(loadConfig().jobStore).toEqual({ dir });
    stubAsync({ ...TICKETS, MCP_JOBS_DIR: join(dir, 'does-not-exist-mcp-jobs') });
    expect(() => loadConfig()).toThrow(/Invalid MCP_JOBS_DIR.*existing, writable directory/);
    stubAsync({ ...TICKETS, MCP_JOBS_DIR: 'relative/jobs' });
    expect(() => loadConfig()).toThrow(/Invalid MCP_JOBS_DIR/);
    stubAsync({ MCP_JOBS_DIR: dir });
    expect(() => loadConfig()).toThrow(/need MCP_TICKET_SECRET/);
    stubAsync({ ...TICKETS, ...S3, MCP_JOBS_DIR: dir });
    expect(() => loadConfig()).toThrow(/MCP_JOBS_DIR or in MCP_S3_\*, not both/);
  });

  test('MCP_FILES_URL: the bucket https address (a trailing slash dropped), only with MCP_S3_*', () => {
    stubAsync({ ...TICKETS, ...S3 });
    expect(loadConfig().filesUrl).toBeUndefined();
    stubAsync({ ...TICKETS, ...S3, MCP_FILES_URL: 'https://mcp-jobs.s3.example.test/' });
    expect(loadConfig().filesUrl).toBe('https://mcp-jobs.s3.example.test');
    stubAsync({ ...TICKETS, ...S3, MCP_FILES_URL: 'https://s3.example.test/mcp-jobs' });
    expect(loadConfig().filesUrl).toBe('https://s3.example.test/mcp-jobs');
    for (const bad of ['http://mcp-jobs.s3.example.test', 'https://mcp-jobs.s3.example.test/?a=1', 'not a url']) {
      stubAsync({ ...TICKETS, ...S3, MCP_FILES_URL: bad });
      expect(() => loadConfig()).toThrow(/Invalid MCP_FILES_URL/);
    }
    stubAsync({ ...TICKETS, MCP_JOBS_DIR: tmpdir(), MCP_FILES_URL: 'https://mcp-jobs.s3.example.test' });
    expect(() => loadConfig()).toThrow(/need an S3 bucket/);
    stubAsync({ MCP_FILES_URL: 'https://mcp-jobs.s3.example.test' });
    expect(() => loadConfig()).toThrow(/need an S3 bucket/);
  });
});
