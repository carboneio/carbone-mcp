import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CarboneClient } from '../../src/carbone/client.js';
import { startHttpServer } from '../../src/server/http.js';

/**
 * Experimental file transfers (io.modelcontextprotocol/files) end to end, over raw 2026-07-28 requests: a mock
 * Carbone, a fake S3 bucket for the files and upload records, and this server's /upload route as the upload target.
 */

const FILES = 'io.modelcontextprotocol/files';
const PDF = Buffer.from('%PDF-1.7 the rendered document');
const TEMPLATE = Buffer.from('PK\u0003\u0004 the template bytes, long enough to be streamed');
const digest = (bytes: Buffer) => ({ algorithm: 'sha-256', value: createHash('sha256').update(bytes).digest('base64url') });

let carbone: Server;
let s3: Server;
let httpServer: Server;
let base: string;
let s3Url: string;
const objects = new Map<string, Buffer>();
let patches: Array<{ path: string; body: Record<string, unknown> }> = [];
let uploads: Array<{ fields: string }> = [];
const signals = ['SIGTERM', 'SIGINT'] as const;
let listenersBefore: unknown[][] = [];

const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

beforeAll(async () => {
  s3 = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = new URL(req.url!, 'http://s3').pathname;
      if (req.method === 'PUT') objects.set(path, Buffer.concat(chunks));
      const object = objects.get(path);
      if (req.method === 'GET' && object === undefined) return res.writeHead(404).end();
      res.writeHead(200).end(req.method === 'GET' ? object : undefined);
    });
  });
  carbone = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const json = (data: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, data }));
      // The render's reportName picks the case: a big file, a link already used, a percent-encoded name.
      if (req.method === 'POST' && req.url === '/render/template') return json({ renderId: `${JSON.parse(body.toString()).reportName ?? 'r1'}.pdf` });
      if (req.method === 'GET' && req.url === '/render/r1.pdf?download=true') {
        return res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="invoice.pdf"' }).end(PDF);
      }
      if (req.method === 'GET' && req.url === '/render/big.pdf?download=true') return res.writeHead(200).end(Buffer.alloc(2 * 1024 * 1024));
      if (req.method === 'GET' && req.url === '/render/accent.pdf?download=true') {
        return res.writeHead(200, { 'Content-Disposition': `attachment; filename="${encodeURIComponent('Facture-é.pdf')}"` }).end(PDF);
      }
      if (req.method === 'POST' && req.url === '/template') {
        uploads.push({ fields: body.toString('latin1') });
        return json({ id: '1530905183164918624', versionId: 'ab'.repeat(32), type: 'docx', size: TEMPLATE.length, deployedAt: 0 });
      }
      if (req.method === 'PATCH') {
        patches.push({ path: req.url!, body: JSON.parse(body.toString()) });
        return json({ versionId: 'ab'.repeat(32) });
      }
      res.writeHead(404).end();
    });
  });
  const carboneUrl = await listen(carbone);
  s3Url = await listen(s3);

  listenersBefore = signals.map((s) => process.listeners(s));
  httpServer = await startHttpServer({
    client: new CarboneClient({ baseUrl: carboneUrl, transport: 'http' }),
    version: '0.0.0-test', port: 0, mcpPath: '/mcp', maxBodyBytes: 1024 * 1024, maxFileBytes: 1024 * 1024,
    allowPrivateNetwork: false, allowedOriginHostnames: [],
    tickets: { secret: Buffer.alloc(32, 7), publicUrl: 'https://mcp.example.test' },
    jobStore: { endpoint: s3Url, region: 'eu-west-1', bucket: 'files', accessKeyId: 'AK', secretAccessKey: 'SK' },
    filesUrl: `${s3Url}/files`,
  });
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const [i, s] of signals.entries()) {
    for (const l of process.listeners(s)) if (!listenersBefore[i].includes(l)) process.removeListener(s, l);
  }
  for (const server of [httpServer, carbone, s3]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

beforeEach(() => {
  patches = [];
  uploads = [];
});

/** A raw 2026-07-28 request, declaring `files` (the client's file capabilities) in its envelope. */
async function mcp(method: string, params: Record<string, unknown> = {}, files?: Record<string, unknown>, server = base) {
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'files-test', version: '0' },
    'io.modelcontextprotocol/clientCapabilities': files ? { extensions: { [FILES]: files } } : {},
  };
  const res = await fetch(`${server}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer k',
      'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...(typeof params['name'] === 'string' && { 'Mcp-Name': params['name'] }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta } }),
    signal: AbortSignal.timeout(5_000),
  });
  return { status: res.status, body: await res.json() as { result?: Record<string, any>; error?: { code: number; message: string; data?: unknown } } };
}

const render = { name: 'render_document', arguments: { template: TEMPLATE.toString('base64'), data: {}, convertTo: 'pdf' } };
const fileArgs = (extra: Record<string, unknown> = {}) => ({
  file: { id: 'file-1', name: 'invoice.docx', mimeType: 'application/octet-stream', size: TEMPLATE.length, digest: digest(TEMPLATE) },
  name: 'Invoice', tags: ['billing'], ...extra,
});

describe('discovery', () => {
  test('server/discover advertises the extension, with uploads', async () => {
    const { body } = await mcp('server/discover');
    expect(body.result!['capabilities'].extensions[FILES]).toEqual({ upload: {} });
  });

  test('the other tools and the instructions are exactly those of a server without file transfers', async () => {
    const plain = await startHttpServer({
      client: new CarboneClient({ baseUrl: 'http://127.0.0.1:9', transport: 'http' }),
      version: '0.0.0-test', port: 0, mcpPath: '/mcp', maxBodyBytes: 1024 * 1024, maxFileBytes: 1024 * 1024,
      allowPrivateNetwork: false, allowedOriginHostnames: [],
      tickets: { secret: Buffer.alloc(32, 7), publicUrl: 'https://mcp.example.test' },
      jobStore: { endpoint: s3Url, region: 'eu-west-1', bucket: 'files', accessKeyId: 'AK', secretAccessKey: 'SK' },
    });
    try {
      const plainBase = `http://127.0.0.1:${(plain.address() as AddressInfo).port}`;
      const [withFiles, without] = await Promise.all([mcp('tools/list'), mcp('tools/list', {}, undefined, plainBase)]);
      expect(withFiles.body.result!['tools'].filter((t: { name: string }) => t.name !== 'upload_template_file')).toEqual(without.body.result!['tools']);
      const [d1, d2] = await Promise.all([mcp('server/discover'), mcp('server/discover', {}, undefined, plainBase)]);
      expect(d1.body.result!['instructions']).toBe(d2.body.result!['instructions']);
      expect(d2.body.result!['capabilities'].extensions?.[FILES]).toBeUndefined();
    } finally {
      plain.closeAllConnections();
      await new Promise((resolve) => plain.close(resolve));
    }
  });

  test('upload_template_file is listed with an x-mcp-file argument', async () => {
    const { body } = await mcp('tools/list');
    const tool = body.result!['tools'].find((t: { name: string }) => t.name === 'upload_template_file');
    expect(tool.inputSchema.properties.file['x-mcp-file']).toEqual({ maxSize: 1024 * 1024 });
    expect(tool.inputSchema.properties.file.required).toEqual(['id', 'mimeType', 'size', 'digest']);
  });
});

describe('downloads', () => {
  test('a call declaring downloads gets the document as a file target, never as a link', async () => {
    const { body } = await mcp('tools/call', render, { download: {} });
    const result = body.result!;
    const [target] = result['_meta'][FILES].downloads;
    expect(target).toMatchObject({ name: 'invoice.pdf', mimeType: 'application/pdf', size: PDF.length, digest: digest(PDF), credentials: 'omit' });
    expect(target.url).toMatch(new RegExp(`^${s3Url}/files/files/[0-9a-f]{32}\\?X-Amz-Algorithm=AWS4-HMAC-SHA256&.*X-Amz-Expires=3600&.*X-Amz-Signature=[0-9a-f]{64}$`));
    expect(JSON.stringify(result['content'])).not.toContain('http');
    // The bucket holds the bytes the target describes.
    expect(Buffer.from(await (await fetch(target.url)).arrayBuffer())).toEqual(PDF);
  });

  test('a call without the declaration keeps the one-time link', async () => {
    const { body } = await mcp('tools/call', render);
    expect(body.result!['_meta']?.[FILES]).toBeUndefined();
    expect(body.result!['content'][0].text).toContain('/render/r1.pdf?download=true');
  });

  test('an explicit returnLink: true keeps the link', async () => {
    const { body } = await mcp('tools/call', { ...render, arguments: { ...render.arguments, returnLink: true } }, { download: {} });
    expect(body.result!['_meta']?.[FILES]).toBeUndefined();
    expect(body.result!['content'][0].text).toContain('/render/r1.pdf?download=true');
  });

  test('the file is named as Carbone named it, decoded', async () => {
    const { body } = await mcp('tools/call', { ...render, arguments: { ...render.arguments, reportName: 'accent' } }, { download: {} });
    expect(body.result!['_meta'][FILES].downloads[0].name).toBe('Facture-é.pdf');
  });

  test('a link already used, or a file over the limit, is a tool error, not a crash', async () => {
    for (const reportName of ['gone', 'big']) {
      const { status, body } = await mcp('tools/call', { ...render, arguments: { ...render.arguments, reportName } }, { download: {} });
      expect(status).toBe(200);
      expect(body.result).toMatchObject({ isError: true });
    }
  });

  test('a declaration with an unknown revision counts as none', async () => {
    const { body } = await mcp('tools/call', render, { download: {}, revision: '2099-01-01' });
    expect(body.result!['_meta']?.[FILES]).toBeUndefined();
  });
});

describe('uploads', () => {
  /** The first call, then the file sent to the target (this server's /upload), as a client does. */
  async function firstCallAndSend(args = fileArgs()) {
    const first = await mcp('tools/call', { name: 'upload_template_file', arguments: args }, { upload: {} });
    const result = first.body.result!;
    expect(result['resultType']).toBe('upload_required');
    const [target] = result['uploads'];
    expect(target).toMatchObject({ fileId: 'file-1', method: 'POST', credentials: 'omit', url: 'https://mcp.example.test/upload' });
    expect(target.headers['Content-Type']).toBe('application/octet-stream');
    const sent = await fetch(`${base}/upload`, { method: 'POST', headers: target.headers, body: TEMPLATE });
    return { requestState: result['requestState'] as string, sent };
  }

  test('a call not declaring uploads is refused with -32021 (HTTP 400), and nothing is stored', async () => {
    const { status, body } = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs() });
    expect(status).toBe(400);
    expect(body.error).toMatchObject({ code: -32021, data: { requiredCapabilities: { extensions: { [FILES]: { upload: {} } } } } });
    expect(uploads).toHaveLength(0);
  });

  test('first call, upload, second call: the template is stored with a staging expiry, then confirmed with its metadata', async () => {
    const { requestState, sent } = await firstCallAndSend();
    expect(sent.status).toBe(200);
    // Staged: no name or tags yet, and an expiry, so it deletes itself if the second call never comes.
    expect(uploads[0]!.fields).toMatch(/name="expireAt"\r\n\r\n\d+/);
    expect(uploads[0]!.fields).not.toContain('Invoice');

    const second = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs(), requestState }, { upload: {} });
    expect(second.body.result!['structuredContent']).toMatchObject({ id: '1530905183164918624', versionId: 'ab'.repeat(32), name: 'Invoice' });
    expect(patches).toEqual([{ path: `/template/${'ab'.repeat(32)}`, body: { name: 'Invoice', tags: ['billing'], expireAt: 0 } }]);
  });

  test('without a name, the template takes the file name', async () => {
    const args = fileArgs({ name: undefined });
    const { requestState } = await firstCallAndSend(args);
    await mcp('tools/call', { name: 'upload_template_file', arguments: args, requestState }, { upload: {} });
    expect(patches[0]!.body).toMatchObject({ name: 'invoice.docx' });
  });

  test('a second call with other arguments, or a forged state, is refused with -32602', async () => {
    const { requestState } = await firstCallAndSend();
    const changed = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs({ name: 'Other' }), requestState }, { upload: {} });
    expect(changed.body.error?.code).toBe(-32602);
    // A character changed in the middle, then 10 from either end, as Anthropic's checklist does.
    for (const at of [Math.floor(requestState.length / 2), 10, requestState.length - 11]) {
      const forged = requestState.slice(0, at) + (requestState[at] === 'A' ? 'B' : 'A') + requestState.slice(at + 1);
      const res = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs(), requestState: forged }, { upload: {} });
      expect(res.body.error?.code).toBe(-32602);
    }
    expect(patches).toHaveLength(0);
  });

  test('a second call before the file arrived reports it, and changes nothing', async () => {
    const first = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs() }, { upload: {} });
    const second = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs(), requestState: first.body.result!['requestState'] }, { upload: {} });
    expect(second.body.result).toMatchObject({ isError: true, content: [{ text: 'The file was not received: send it again.' }] });
    expect(patches).toHaveLength(0);
  });

  test('a file over the limit or with an invalid digest is refused before any upload target', async () => {
    const big = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs({ file: { ...fileArgs().file, size: 2 * 1024 * 1024 } }) }, { upload: {} });
    expect(big.body.result).toMatchObject({ isError: true });
    const bad = await mcp('tools/call', { name: 'upload_template_file', arguments: fileArgs({ file: { ...fileArgs().file, digest: { algorithm: 'sha-256', value: 'x' } } }) }, { upload: {} });
    expect(bad.body.result).toMatchObject({ isError: true });
  });
});
