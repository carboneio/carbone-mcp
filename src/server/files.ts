import { createHash, randomBytes } from 'node:crypto';
import { basename, extname } from 'node:path';
import { z } from 'zod';
import { ProtocolError, type JSONRPCRequest, type ServerContext, type ServerExtension } from '@modelcontextprotocol/server';
import { callOptionsFrom, type CarboneClient } from '../carbone/client.js';
import type { UploadTemplateResult } from '../carbone/types.js';
import { formatError } from '../utils/errors.js';
import { getMimeType } from '../utils/file.js';
import { describeUpload, uploadTemplateFileSchemaFor, uploadTemplateFileToolName } from '../tools/templates.js';
import { type ToolName, NO_TOOLS } from '../tools/toolNames.js';
import { Sealer } from './sealer.js';
import type { FileStore, ObjectStore } from './objectStore.js';
import { type UploadIssuer, type UploadRecords, uploadCallerFrom } from './upload.js';
import { callerIdFrom } from './caller.js';
import { log, withOutcome } from './log.js';

/**
 * Experimental support of the MCP File Uploads and Downloads extension (a draft, expected to change):
 * https://github.com/modelcontextprotocol/experimental-ext-file-uploads. HTTP only, with MCP_FILES_URL.
 *
 * Downloads: when a call declares them, a document that would come back as a one-time Carbone link is fetched once,
 * stored in the bucket, and returned as a download target (a presigned GET URL the client fetches itself).
 * Uploads: upload_template_file answers its first call with an upload target, the /upload route (upload.ts), which
 * streams the file into Carbone with a short expiry and records the result; the second call applies the metadata.
 */

export const FILES_EXTENSION = 'io.modelcontextprotocol/files';
/** The first protocol revision the extension works with; older calls declare nothing. */
const MIN_REVISION = '2026-07-28';
/** Download URLs live about an hour, as clients expect. */
const DOWNLOAD_SECONDS = 3600;
/** Upload URLs: clients may start sending up to 20 minutes after the target is returned. */
const UPLOAD_TARGET_SECONDS = 25 * 60;
/** An upload's requestState outlives its target. */
const STATE_SECONDS = 3600;
/** An uploaded template deletes itself after this, unless the second call confirms it. */
const STAGING_SECONDS = 2 * 3600;
/** -32021: the call lacks a client capability the tool needs (defined by the extension). */
const MISSING_CAPABILITY = -32021;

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
            url: store.presignGet(key, baseUrl, DOWNLOAD_SECONDS),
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

/** Upload records in the shared store, sealed like async render results, under a hash of the ticket's nonce. */
interface UploadRecord { exp: number; nonce: string; result: UploadTemplateResult }

function createUploadRecords(store: ObjectStore, secret: Buffer, publicUrl: string): UploadRecords & { get(nonce: string): Promise<UploadTemplateResult | undefined> } {
  const sealer = new Sealer<UploadRecord>(secret, publicUrl, 'upload record');
  const key = (nonce: string) => `uploads/${createHash('sha256').update(nonce).digest('hex')}`;
  return {
    async put(nonce, result) {
      await store.put(key(nonce), sealer.seal({ exp: Math.floor(Date.now() / 1000) + STATE_SECONDS, nonce, result }));
    },
    async get(nonce) {
      const stored = await store.get(key(nonce));
      const record = stored === undefined ? undefined : sealer.open(stored);
      return record?.nonce === nonce ? record.result : undefined;
    },
  };
}

/** Members sorted at every level, so two calls with the same arguments compare equal whatever their order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** What requestState carries: the call it was issued for (b), and the upload ticket's nonce (n). */
interface UploadState { exp: number; b: string; n: string }

export function createFileTransfers(options: {
  client: CarboneClient;
  /** The S3 bucket (MCP_S3_*), and its public address (MCP_FILES_URL). */
  store: FileStore;
  filesUrl: string;
  secret: Buffer;
  publicUrl: string;
  /** upload_template_file is off without it (or when MCP_ENABLED_TOOLS leaves it out). */
  uploads?: UploadIssuer;
  maxFileBytes: number;
  disabledTools?: ReadonlySet<ToolName>;
}): FileTransfers & { records: UploadRecords } {
  const { client, store, uploads, maxFileBytes, disabledTools = NO_TOOLS } = options;
  const records = createUploadRecords(store, options.secret, options.publicUrl);
  const states = new Sealer<UploadState>(options.secret, options.publicUrl, 'upload state');
  const input = z.object(uploadTemplateFileSchemaFor(maxFileBytes));
  const binding = (ctx: ServerContext, args: unknown) =>
    createHash('sha256').update(`${uploadTemplateFileToolName}\0${callerIdFrom(ctx)}\0${canonicalJson(args)}`).digest('base64url');

  /** upload_template_file, both calls. Protocol errors are thrown, which a tool handler could not do. */
  const answerUpload = withOutcome(async (request: JSONRPCRequest, ctx: ServerContext): Promise<object> => {
    const raw = (request.params?.['arguments'] ?? {}) as Record<string, unknown>;
    const parsed = input.safeParse(raw);
    if (!parsed.success) return fail(`Invalid arguments: ${z.prettifyError(parsed.error)}`);
    const { file, ...fields } = parsed.data;
    const state = ctx.mcpReq.requestState() ?? undefined;
    const nowSeconds = Math.floor(Date.now() / 1000);

    if (state === undefined) {
      if (isObject(raw['file']) && 'data' in raw['file']) return fail('This server does not take file contents in the call: send the file itself.');
      if (!declaredFiles(ctx.mcpReq.envelope).upload) {
        throw new ProtocolError(MISSING_CAPABILITY, "This app can't send files to this connector, so the tool didn't run.", {
          requiredCapabilities: { extensions: { [FILES_EXTENSION]: { upload: {} } } },
        });
      }
      if (file.size === 0) return fail('The file is empty.');
      if (file.size > maxFileBytes) return fail(`The file is ${file.size} bytes, over this server's limit of ${maxFileBytes} bytes.`);
      if (!/^[\w-]{43}$/.test(file.digest.value)) return fail('The file digest must be its SHA-256 in base64url.');
      try {
        client.assertCanAuthenticate(callOptionsFrom(ctx));
      } catch (error) {
        return fail(formatError(error));
      }
      // Stored with a short expiry, so a file whose second call never comes deletes itself.
      const issued = uploads!.issue(
        { size: file.size, sha256: Buffer.from(file.digest.value, 'base64url').toString('hex'), fields: { versioning: fields.versioning, id: fields.id, expireAt: nowSeconds + STAGING_SECONDS } },
        uploadCallerFrom(ctx),
        { ttlSeconds: UPLOAD_TARGET_SECONDS, record: true }
      );
      return {
        resultType: 'upload_required',
        content: [],
        uploads: [{
          fileId: file.id, url: issued.uploadUrl, method: 'POST', credentials: 'omit',
          // octet-stream: the /upload route reads the raw body, never a form or JSON.
          headers: { ...issued.headers, 'Content-Type': 'application/octet-stream' },
        }],
        requestState: states.seal({ exp: nowSeconds + STATE_SECONDS, b: binding(ctx, raw), n: issued.nonce }),
      };
    }

    const opened = typeof state === 'string' ? states.open(state) : undefined;
    if (!opened) throw new ProtocolError(-32602, 'This upload has expired or is not valid: send the file again.');
    if (opened.b !== binding(ctx, raw)) throw new ProtocolError(-32602, 'This call does not match the one the file was sent for.');
    let result: UploadTemplateResult | undefined;
    try {
      result = await records.get(opened.n);
    } catch (err) {
      log('warn', { msg: 'upload_template_file: the bucket cannot be read', error: err instanceof Error ? err.message : String(err) });
      return fail('Could not confirm the upload: try again in a few seconds.');
    }
    if (!result) return fail('The file was not received: send it again.');
    try {
      // Confirms the upload: the metadata, and the expiry asked for (none by default) instead of the staging one.
      const { category, comment, tags, deployedAt, expireAt = 0 } = fields;
      const name = fields.name ?? (file.name?.slice(0, 200) || undefined);
      await client.updateTemplate({
        templateId: 'versionId' in result ? result.versionId : result.templateId,
        name, category, comment, tags, deployedAt, expireAt,
      }, callOptionsFrom(ctx));
      const stored = deployedAt !== undefined && 'versionId' in result ? { ...result, deployedAt } : result;
      const { text, structuredContent } = describeUpload(stored, name, disabledTools);
      return { content: [{ type: 'text', text }], structuredContent };
    } catch (error) {
      return fail(formatError(error));
    }
  });

  const served = !!uploads && !disabledTools.has(uploadTemplateFileToolName);
  return {
    records,
    uploads: served,
    downloadsFor(ctx) {
      return declaredFiles(ctx.mcpReq.envelope).download ? createDownloads(client, store, options.filesUrl, maxFileBytes, ctx.mcpReq.signal) : undefined;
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
