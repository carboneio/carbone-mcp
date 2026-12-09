import { createHash, randomBytes } from 'node:crypto';
import { basename, extname } from 'node:path';
import { z } from 'zod';
import { ProtocolError, type JSONRPCRequest, type ServerContext, type ServerExtension } from '@modelcontextprotocol/server';
import { callOptionsFrom, type CarboneClient } from '../carbone/client.js';
import { formatError } from '../utils/errors.js';
import { getMimeType } from '../utils/file.js';
import { describeUpload, uploadTemplateFileSchemaFor, uploadTemplateFileToolName } from '../tools/templates.js';
import { type ToolName, NO_TOOLS } from '../tools/toolNames.js';
import { Sealer } from './sealer.js';
import type { FileStore } from './objectStore.js';
import { type BodyProgress, uploadFormFields, verifiedBody } from './upload.js';
import { callerIdFrom } from './caller.js';
import { log, withOutcome } from './log.js';

/**
 * Experimental support of the MCP File Uploads and Downloads extension (a draft, expected to change):
 * https://github.com/modelcontextprotocol/experimental-ext-file-uploads. HTTP only, with MCP_FILES_URL.
 *
 * Downloads: when a call declares them, a document that would come back as a one-time Carbone link is fetched once,
 * stored in the bucket, and returned as a download target (a presigned GET URL the client fetches itself).
 * Uploads: upload_template_file answers its first call with an upload target, a presigned PUT into the bucket's staging
 * area (size signed, one write only); the second call, made with the client's current credential, confirms the file,
 * consumes its requestState, then streams the file into Carbone, hashed on the way. No credential leaves the server.
 */

export const FILES_EXTENSION = 'io.modelcontextprotocol/files';
/** The first protocol revision the extension works with; older calls declare nothing. */
const MIN_REVISION = '2026-07-28';
/** Download URLs live about an hour, as clients expect. */
const DOWNLOAD_SECONDS = 3600;
/** Upload targets: clients may start sending up to 20 minutes after the target is returned. */
const UPLOAD_TARGET_SECONDS = 25 * 60;
/** An upload's requestState outlives its target, so a transfer started late still has time for the retry. */
const STATE_SECONDS = 3600;
/** The retry checks the file and streams it into Carbone within this, in all: clients wait 60 s for a tool call. */
const FINALIZE_TIMEOUT_MS = 50_000;
/** The extension's errors: a capability the call did not declare, and a requestState or binding that fails. */
const MISSING_CAPABILITY = -32021;
const INVALID_PARAMS = -32602;

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };
type FileBytes = { buffer: Buffer; filename: string };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const fail = (text: string): ToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** What a call's client declared for the extension. A revision this server does not know counts as nothing. */
export function declaredFiles(envelope: unknown): { upload: boolean; download: boolean } {
  const meta = isObject(envelope) ? envelope : {};
  const version = meta['io.modelcontextprotocol/protocolVersion'];
  const capabilities = meta['io.modelcontextprotocol/clientCapabilities'];
  const settings = isObject(capabilities) && isObject(capabilities['extensions']) ? capabilities['extensions'][FILES_EXTENSION] : undefined;
  if (typeof version !== 'string' || version < MIN_REVISION || !isObject(settings) || 'revision' in settings) {
    return { upload: false, download: false };
  }
  return { upload: isObject(settings['upload']), download: isObject(settings['download']) };
}

/** Delivers documents as files the client fetches (one call's, with its cancellation signal). */
export interface FileDownloads {
  /** The document behind a one-time renderId, named by `rename` (withReportName) when given. */
  render(renderId: string, rename?: (file: FileBytes) => FileBytes): Promise<ToolResult>;
  file(file: FileBytes): Promise<ToolResult>;
}

/** What the tools see of file transfers (FileContext.files). */
export interface FileTransfers {
  /** This call's downloads, or undefined when its client did not declare them. */
  downloadsFor(ctx: { mcpReq: { envelope?: unknown; signal: AbortSignal } }): FileDownloads | undefined;
  /** upload_template_file is served; its calls are answered by `extension`. */
  uploads: boolean;
  /** Installed on every McpServer: advertises the extension and answers upload_template_file. */
  extension: ServerExtension;
}

/** A file name with no folder, as download targets need. Carbone percent-encodes it in Content-Disposition. */
function downloadName(filename: string): string {
  let name = filename;
  try { name = decodeURIComponent(filename); } catch { /* not encoded */ }
  return basename(name.replace(/\\/g, '/')).replace(/[\x00-\x1f"]/g, '_') || 'document';
}

function createDownloads(client: CarboneClient, store: FileStore, baseUrl: string, maxBytes: number, signal: AbortSignal): FileDownloads {
  const file = async ({ buffer, filename }: FileBytes): Promise<ToolResult> => {
    const name = downloadName(filename);
    const mimeType = getMimeType(extname(name).slice(1) || 'bin');
    const key = `files/${randomBytes(16).toString('hex')}`;
    // Tried twice: a one-time render link is already used, so a failure here loses the document.
    const put = () => store.putFile(key, buffer, mimeType);
    try {
      await put().catch(put);
    } catch (err) {
      // The store's own error (a status, a host) stays in the server log.
      log('warn', { msg: 'file download: the bucket cannot be written', error: err instanceof Error ? err.message : String(err) });
      return fail('The document could not be delivered as a file: generate it again.');
    }
    return {
      // The URL appears only in the target: a copy elsewhere makes clients drop the file.
      content: [{ type: 'text', text: `${name} (${buffer.length} bytes) is delivered to the user as a file: no link to share.` }],
      _meta: {
        [FILES_EXTENSION]: {
          downloads: [{
            name, mimeType, size: buffer.length,
            digest: { algorithm: 'sha-256', value: createHash('sha256').update(buffer).digest('base64url') },
            url: store.presign('GET', key, baseUrl, DOWNLOAD_SECONDS),
            credentials: 'omit',
          }],
        },
      },
    };
  };
  return {
    file,
    async render(renderId, rename) {
      const fetched = await client.downloadRender(renderId, maxBytes, signal);
      return file(rename ? rename(fetched) : fetched);
    },
  };
}

/** Members sorted at every level, so two calls with the same arguments compare equal whatever their order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** What requestState carries: the call it binds (b), and its staged file: key, size and SHA-256 in hex. */
interface UploadState { exp: number; b: string; k: string; z: number; h: string }

const storeError = (msg: string, err: unknown) => log('warn', { msg, error: err instanceof Error ? err.message : String(err) });

export function createFileTransfers(options: {
  client: CarboneClient;
  /** The S3 bucket (MCP_S3_*), and its public address (MCP_FILES_URL). */
  store: FileStore;
  filesUrl: string;
  secret: Buffer;
  publicUrl: string;
  /** Serve upload_template_file (off when MCP_ENABLED_TOOLS leaves it out). */
  uploads: boolean;
  maxFileBytes: number;
  disabledTools?: ReadonlySet<ToolName>;
}): FileTransfers {
  const { client, store, filesUrl, uploads, maxFileBytes, disabledTools = NO_TOOLS } = options;
  const states = new Sealer<UploadState>(options.secret, options.publicUrl, 'upload state');
  const input = z.object(uploadTemplateFileSchemaFor(maxFileBytes));
  // The tool, the principal, the arguments and the file's target: what a retry must match.
  const binding = (ctx: ServerContext, args: unknown, key: string) =>
    createHash('sha256').update(`${uploadTemplateFileToolName}\0${callerIdFrom(ctx)}\0${key}\0${canonicalJson(args)}`).digest('base64url');

  /** upload_template_file, both calls. Protocol errors are thrown, which a tool handler could not do. */
  const answerUpload = withOutcome(async (request: JSONRPCRequest, ctx: ServerContext): Promise<object> => {
    const raw = (request.params?.['arguments'] ?? {}) as Record<string, unknown>;
    const parsed = input.safeParse(raw);
    if (!parsed.success) return fail(`Invalid arguments: ${z.prettifyError(parsed.error)}`);
    const { file, ...fields } = parsed.data;
    const state = ctx.mcpReq.requestState() ?? undefined;
    const nowSeconds = Math.floor(Date.now() / 1000);

    if (state === undefined) {
      // No inline contents (maxInlineBytes is not offered), whether or not the call declared the extension.
      if (isObject(raw['file']) && 'data' in raw['file']) return fail('This server does not take file contents in the call: send the file itself.');
      if (file.size === 0) return fail('The file is empty.');
      if (!declaredFiles(ctx.mcpReq.envelope).upload) {
        throw new ProtocolError(MISSING_CAPABILITY, "This app can't send files to this connector, so the tool didn't run.", {
          requiredCapabilities: { extensions: { [FILES_EXTENSION]: { upload: {} } } },
        });
      }
      if (file.size > maxFileBytes) return fail(`The file is ${file.size} bytes, over this server's limit of ${maxFileBytes} bytes.`);
      if (!/^[\w-]{43}$/.test(file.digest.value)) return fail('The file digest must be its SHA-256 in base64url.');
      try {
        client.assertCanAuthenticate(callOptionsFrom(ctx));
      } catch (error) {
        return fail(formatError(error));
      }
      // A staging place of its own, written once at the declared size: a different file or a second write is refused.
      const key = `uploads/${randomBytes(16).toString('hex')}`;
      return {
        resultType: 'upload_required',
        content: [],
        uploads: [{
          fileId: file.id,
          url: store.presign('PUT', key, filesUrl, UPLOAD_TARGET_SECONDS, { 'content-length': String(file.size), 'if-none-match': '*' }),
          method: 'PUT',
          headers: { 'If-None-Match': '*' },
          credentials: 'omit',
        }],
        requestState: states.seal({
          exp: nowSeconds + STATE_SECONDS, b: binding(ctx, raw, key), k: key, z: file.size,
          h: Buffer.from(file.digest.value, 'base64url').toString('hex'),
        }),
      };
    }

    // The retry, in the order the extension sets: state, binding, bytes, consume, finalize.
    const deadline = Date.now() + FINALIZE_TIMEOUT_MS;
    const left = () => Math.max(1, deadline - Date.now());
    const opened = typeof state === 'string' ? states.open(state) : undefined;
    if (!opened) throw new ProtocolError(INVALID_PARAMS, 'This upload has expired or is not valid: send the file again.');
    if (opened.b !== binding(ctx, raw, opened.k)) throw new ProtocolError(INVALID_PARAMS, 'This call does not match the one the file was sent for.');
    // Confirmed before the state is used: the staged file is there, at the declared size, with the declared SHA-256.
    // The target wrote it once and can no longer change it, so this is the copy finalized below.
    const check: BodyProgress = { received: 0, done: false };
    try {
      if (await store.size(opened.k) !== opened.z) return fail('The file was not received: send it again.');
      const staged = await store.stream(opened.k, left());
      if (!staged) return fail('The file was not received: send it again.');
      for await (const _ of verifiedBody(staged, { size: opened.z, sha256: opened.h }, check)) { /* hashing */ }
    } catch (err) {
      if (check.wrongHash) return fail('The file received is not the one declared (its SHA-256 differs): nothing was stored.');
      storeError('upload_template_file: the bucket cannot be read', err);
      return fail('Could not confirm the upload: try again in a few seconds.');
    }
    let first: boolean;
    try {
      // Kept until the bucket's lifecycle rule removes it, long after the requestState expires.
      first = await store.create(`${opened.k}.used`, '');
    } catch (err) {
      storeError('upload_template_file: the bucket cannot be written', err);
      return fail('Could not confirm the upload: try again in a few seconds.');
    }
    if (!first) throw new ProtocolError(INVALID_PARAMS, 'This upload was already used.');

    const name = fields.name ?? (file.name?.slice(0, 200) || undefined);
    const progress: BodyProgress = { received: 0, done: false };
    try {
      const staged = await store.stream(opened.k, left());
      if (!staged) return fail('The file was not received: send it again.');
      const { versioning, id, category, comment, tags, deployedAt, expireAt } = fields;
      const result = await client.uploadTemplateStream({
        // The staging key's random part salts a legacy (versioning: false) upload, as the ticket nonce does.
        fields: uploadFormFields({ nonce: opened.k.slice(8), fields: { versioning, id, name, category, comment, tags, deployedAt, expireAt } }),
        size: opened.z,
        // Checked again as it streams: a read that differs from the confirmed one stops before Carbone stores it.
        content: verifiedBody(staged, { size: opened.z, sha256: opened.h }, progress),
        timeoutMs: left(),
      }, callOptionsFrom(ctx));
      const { text, structuredContent } = describeUpload(result, name, disabledTools);
      return { content: [{ type: 'text', text }], structuredContent };
    } catch (error) {
      if (progress.wrongHash) return fail('The file received is not the one declared (its SHA-256 differs): nothing was stored.');
      return fail(formatError(error));
    }
  });

  const served = uploads && !disabledTools.has(uploadTemplateFileToolName);
  return {
    uploads: served,
    downloadsFor(ctx) {
      return declaredFiles(ctx.mcpReq.envelope).download ? createDownloads(client, store, filesUrl, maxFileBytes, ctx.mcpReq.signal) : undefined;
    },
    extension: {
      id: FILES_EXTENSION,
      setup(ext) {
        ext.capability(served ? { upload: {} } : {});
        if (served) {
          ext.use('tools/call', (request, ctx, next) =>
            request.params?.['name'] === uploadTemplateFileToolName ? answerUpload(request, ctx) as never : next(request, ctx));
        }
      },
    },
  };
}
