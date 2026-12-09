import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, extname } from 'node:path';
import {
  writeOutputFile, toToolContent, isInlineFormat,
  type FormatArg, type TextContent, type ImageContent, type EmbeddedResource,
} from '../utils/file.js';
import type { UploadIssuer } from '../server/upload.js';
import type { Jobs } from '../server/jobs.js';
import type { FileDownloads, FileTransfers } from '../server/files.js';
import type { ToolName } from './toolNames.js';

/** Config threaded from the server into file-producing tools (set per transport in the entry points). */
export interface FileContext {
  /** Whether the tool may write outputPath to local disk (stdio only — not HTTP, where it would land on the server). */
  allowFileOutput: boolean;
  /**
   * Whether the tool may READ a local filesystem path supplied by the caller (stdio only). In HTTP
   * mode the path would resolve on the server's disk, so remote callers must not be able to read it.
   */
  allowFileInput: boolean;
  /**
   * Whether user-supplied URLs may resolve to private/internal addresses (CARBONE_ALLOW_PRIVATE_NETWORK).
   * Off by default — blocks SSRF to cloud metadata, localhost, and RFC1918 hosts.
   */
  allowPrivateNetwork: boolean;
  /** Maximum size in bytes for a resolved input file (from CARBONE_MAX_FILE_BYTES). */
  maxFileBytes: number;
  /** HTTP with MCP_TICKET_SECRET: issues upload_template's upload URLs. */
  uploads?: UploadIssuer;
  /** HTTP with MCP_TICKET_SECRET and an object store: runs render_document's async renders. */
  jobs?: Jobs;
  /** HTTP with MCP_FILES_URL: file transfers (src/server/files.ts). */
  files?: FileTransfers;
  /** Set for one call whose client declared file downloads: documents come back as files it fetches. */
  downloads?: FileDownloads;
  /** The Carbone Skill is served: get_capabilities names its URI. */
  skill?: boolean;
  /** The tools MCP_ENABLED_TOOLS leaves out: a result's advice does not name them (withoutTools). */
  disabledTools?: ReadonlySet<ToolName>;
}

/**
 * Save a generated/converted document to a local path when local file output is allowed (stdio mode),
 * otherwise return a clear rejection (HTTP mode — the file would land on the server, not the client).
 */
export async function saveOrReject(params: {
  buffer: Buffer;
  format: FormatArg;
  outputPath: string;
  allowFileOutput: boolean;
}): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
  if (!params.allowFileOutput) {
    return {
      isError: true,
      content: [{
        type: 'text',
        text:
          'outputPath is only supported in stdio (local) mode. In HTTP mode the file would be written ' +
          'to the server, not your machine. Omit outputPath to receive the document inline.',
      }],
    };
  }

  const { path, size } = await writeOutputFile(params.outputPath, params.buffer);
  const formatName = typeof params.format === 'string' ? params.format : params.format.formatName;
  return {
    content: [{ type: 'text', text: `Document saved to ${path} (${size} bytes, ${formatName}).` }],
  };
}

/**
 * Decide how a generated/converted document is returned to the client:
 *  - outputPath set                     → save to that path (stdio) or reject (HTTP)
 *  - asAttachment set                   → EmbeddedResource blob (explicit download, any format)
 *  - inline-safe (text / png,jpg,gif,webp) → returned inline (text or image block)
 *  - everything else (PDF, Office, svg/tiff/bmp, zip, …) → NOT inlined by default: clients can't
 *    render a raw binary blob (some mis-route it to an invalid image block) and base64 bloats the
 *    context. Saved to a temp file in stdio (path returned), or summarized with guidance in HTTP.
 */
export async function deliverDocument(params: {
  buffer: Buffer;
  filename: string;
  format: FormatArg;
  outputPath?: string;
  asAttachment?: boolean;
  allowFileOutput: boolean;
  /** The calling tool has a returnLink parameter (not download_template): the hint may name it. */
  offerReturnLink?: boolean;
}): Promise<{ content: Array<TextContent | ImageContent | EmbeddedResource>; isError?: boolean }> {
  const fmt = typeof params.format === 'string' ? params.format : params.format.formatName;

  if (params.outputPath) {
    return saveOrReject({ buffer: params.buffer, format: params.format, outputPath: params.outputPath, allowFileOutput: params.allowFileOutput });
  }

  if (params.asAttachment || isInlineFormat(params.format)) {
    return { content: [toToolContent(params.buffer, params.filename, params.format, params.asAttachment)] };
  }

  // Binary, no explicit delivery requested.
  if (params.allowFileOutput) {
    // stdio: save to a temp file (persistent, re-openable — no fragile one-time link). Each document
    // gets its own fresh private directory (mkdtemp, 0o700), so the shared temp dir is never written
    // directly: no existing file is overwritten and no planted symlink is followed.
    const name = basename(params.filename);
    const dir = await mkdtemp(join(tmpdir(), 'carbone-mcp-'));
    const { path } = await writeOutputFile(
      join(dir, name && name !== '.' && name !== '..' ? name : `carbone-output.${fmt}`),
      params.buffer
    );
    return {
      content: [{
        type: 'text',
        text: `Generated ${fmt} (${params.buffer.length} bytes) saved to ${path}. ` +
          (params.offerReturnLink
            ? 'Pass outputPath to choose the destination, asAttachment to receive it inline, or returnLink for a download URL.'
            : 'Pass outputPath to choose the destination, or asAttachment to receive it inline.'),
      }],
    };
  }
  // HTTP: no local disk — return the bytes as an attachment (EmbeddedResource).
  return { content: [toToolContent(params.buffer, params.filename, params.format, true)] };
}

/**
 * Whether a render/convert asks Carbone for a one-time link (renderId) rather than the bytes. An explicit
 * returnLink wins. Otherwise, over HTTP only, a format that is not returned inline (PDF, Office, …) gets a link:
 * claude.ai and Claude Desktop mishandle a binary EmbeddedResource, and its base64 would fill the context. Without
 * convertTo the output keeps the template's format, unknown here, so it gets a link too. stdio keeps the bytes
 * (saved to a temp file), and asAttachment / outputPath ask for the bytes explicitly.
 */
export function wantsLink(params: {
  returnLink?: boolean;
  asAttachment?: boolean;
  outputPath?: string;
  convertTo?: FormatArg;
  allowFileOutput: boolean;
}): boolean {
  if (params.returnLink !== undefined) return params.returnLink;
  if (params.allowFileOutput || params.asAttachment || params.outputPath) return false;
  return params.convertTo === undefined || !isInlineFormat(params.convertTo);
}

/** Build the tool result for a returnLink render: a public, short-lived, one-time download URL. */
export function oneTimeLinkResult(
  url: string,
  format: FormatArg
): { content: Array<TextContent | ImageContent | EmbeddedResource> } {
  const fmt = typeof format === 'string' ? format : format.formatName;
  return {
    content: [{
      type: 'text',
      text:
        `Generated ${fmt}. One-time download link (no login required):\n${url}\n\n` +
        'IMPORTANT: this link is short-lived and works only ONCE — Carbone deletes the file after the first ' +
        'download. Give it to the user as-is; do NOT fetch, open, or preview it yourself, because the first ' +
        'request consumes it and the user would then get a 404.',
    }],
  };
}

/**
 * Name a delivered document "<reportName>.<ext>" on the MCP side. Carbone resolves `reportName` during the
 * templating pass, so a request that skips templating (convert_document, render_document with keepTags) gets
 * "report.<ext>" back whatever reportName says (verified live). The name is used literally: path separators and
 * control characters become "_", and an extension already matching the output is not doubled.
 * Results without bytes (returnLink renderId, async message) are returned unchanged.
 */
export function withReportName<R extends { buffer: Buffer; filename: string } | { renderId: string } | { async: true; message: string }>(
  result: R,
  reportName: string | undefined,
  convertTo: FormatArg | undefined
): R {
  if (!reportName || !('filename' in result)) return result;
  const target = convertTo === undefined ? '' : (typeof convertTo === 'string' ? convertTo : convertTo.formatName);
  const ext = extname(result.filename) || (target ? `.${target}` : '');
  const name = reportName.replace(/[/\\\x00-\x1f]/g, '_');
  return { ...result, filename: ext && name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext };
}

/**
 * Single entry point for turning any render/convert result into a tool result — the one place that
 * picks the output mode. Handlers just call `deliver(result, convertTo, opts)`:
 *   - async (webhook)  → the queued message
 *   - renderId (returnLink) → one-time download URL
 *   - bytes            → outputPath / asAttachment / inline / binary default (see deliverDocument)
 */
export function deliver(
  result: { buffer: Buffer; filename: string } | { renderId: string } | { async: true; message: string },
  convertTo: FormatArg | undefined,
  opts: {
    outputPath?: string; asAttachment?: boolean; allowFileOutput: boolean; renderUrl: (renderId: string) => string;
    /** The call's file downloads (see FileContext), and how to name the file (withReportName). */
    downloads?: FileDownloads; rename?: (file: { buffer: Buffer; filename: string }) => { buffer: Buffer; filename: string };
  }
): Promise<{ content: Array<TextContent | ImageContent | EmbeddedResource>; isError?: boolean }> | { content: Array<TextContent | ImageContent | EmbeddedResource>; isError?: boolean } {
  if ('async' in result) {
    return { content: [{ type: 'text', text: result.message }] };
  }
  if ('renderId' in result) {
    return opts.downloads
      ? opts.downloads.render(result.renderId, opts.rename)
      : oneTimeLinkResult(opts.renderUrl(result.renderId), convertTo ?? 'document');
  }
  const format = convertTo ?? result.filename.split('.').pop() ?? 'pdf';
  return deliverDocument({
    buffer: result.buffer,
    filename: result.filename,
    format,
    outputPath: opts.outputPath,
    asAttachment: opts.asAttachment,
    allowFileOutput: opts.allowFileOutput,
    offerReturnLink: true, // deliver() serves render_document and convert_document, which both have returnLink
  });
}
