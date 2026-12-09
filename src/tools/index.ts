import { z } from 'zod';
import type { McpServer, StandardSchemaWithJSON, ToolAnnotations } from '@modelcontextprotocol/server';
import { callOptionsFrom, type CarboneClient } from '../carbone/client.js';
import type { FileContext } from './output.js';
import type { IoModes } from './inputForms.js';
import { type ToolName, NO_TOOLS, errorWithoutTools, withoutTools } from './toolNames.js';
import { chatFileMeta } from './attachments.js';
import { uploadCallerFrom } from '../server/upload.js';
import { callerIdFrom } from '../server/caller.js';
import { withOutcome } from '../server/log.js';

import {
  convertDocumentToolName,
  convertDocumentDescriptionFor,
  convertDocumentSchemaFor,
  handleConvertDocument,
} from './convert.js';

import {
  renderDocumentToolName,
  renderDocumentDescriptionFor,
  renderDocumentSchemaFor,
  handleRenderDocument,
  getRenderResultToolName,
  getRenderResultDescription,
  getRenderResultSchema,
  handleGetRenderResult,
} from './render.js';

import {
  inspectTemplateToolName,
  inspectTemplateDescriptionFor,
  inspectTemplateSchemaFor,
  inspectTemplateOutputSchema,
  handleInspectTemplate,
} from './inspect.js';

import {
  listTemplatesToolName,
  listTemplatesDescription,
  listTemplatesSchema,
  listTemplatesOutputSchema,
  handleListTemplates,
  listCategoriesToolName,
  listCategoriesDescription,
  listCategoriesOutputSchema,
  handleListCategories,
  listTagsToolName,
  listTagsDescription,
  listTagsOutputSchema,
  handleListTags,
  uploadTemplateToolName,
  uploadTemplateDescriptionFor,
  uploadTemplateSchemaFor,
  uploadTemplateOutputSchema,
  handleUploadTemplate,
  uploadTemplateFileToolName,
  uploadTemplateFileDescription,
  uploadTemplateFileSchemaFor,
  updateTemplateMetadataToolName,
  updateTemplateMetadataDescription,
  updateTemplateMetadataSchema,
  updateTemplateMetadataOutputSchema,
  handleUpdateTemplateMetadata,
  deleteTemplateToolName,
  deleteTemplateDescription,
  deleteTemplateSchema,
  handleDeleteTemplate,
  downloadTemplateToolName,
  downloadTemplateDescriptionFor,
  downloadTemplateSchemaFor,
  handleDownloadTemplate,
} from './templates.js';

import {
  getApiStatusToolName,
  getApiStatusDescription,
  getApiStatusOutputSchema,
  handleGetApiStatus,
  getCapabilitiesToolName,
  getCapabilitiesDescription,
  handleGetCapabilities,
} from './info.js';

import {
  findTemplateExamplesToolName,
  findTemplateExamplesDescription,
  findTemplateExamplesSchema,
  findTemplateExamplesOutputSchema,
  handleFindTemplateExamples,
} from './examples.js';

// Tool schemas wrapped with z.object() once, at module scope: registerTools() runs for every HTTP request
// (a fresh McpServer each time), and the SDK deprecates passing raw shapes to registerTool.
const listTemplatesInput           = z.object(listTemplatesSchema);
const listTemplatesOutput          = z.object(listTemplatesOutputSchema);
const listCategoriesOutput         = z.object(listCategoriesOutputSchema);
const listTagsOutput               = z.object(listTagsOutputSchema);
const uploadTemplateOutput         = z.object(uploadTemplateOutputSchema);
// `id`, the 1.6.0 name of moveToTemplateId, is accepted but not listed (see withHiddenFields).
const updateTemplateMetadataFull   = z.object(updateTemplateMetadataSchema);
const updateTemplateMetadataInput  = withHiddenFields(updateTemplateMetadataFull, updateTemplateMetadataFull.omit({ id: true }));
const updateTemplateMetadataOutput = z.object(updateTemplateMetadataOutputSchema);
const deleteTemplateInput          = z.object(deleteTemplateSchema);
const getRenderResultInput         = z.object(getRenderResultSchema);
const getApiStatusOutput           = z.object(getApiStatusOutputSchema);
const inspectTemplateOutput        = z.object(inspectTemplateOutputSchema);
const findTemplateExamplesInput   = z.object(findTemplateExamplesSchema);
const findTemplateExamplesOutput  = z.object(findTemplateExamplesOutputSchema);
/** upload_template_file's input states the size limit, a per-server setting: built once per value. */
const uploadTemplateFileInputs = new Map<number, z.ZodObject>();
function uploadTemplateFileInput(maxBytes: number): z.ZodObject {
  let input = uploadTemplateFileInputs.get(maxBytes);
  if (!input) uploadTemplateFileInputs.set(maxBytes, input = z.object(uploadTemplateFileSchemaFor(maxBytes)));
  return input;
}

/**
 * A tool input schema that validates with `full` but is listed as `shown`: a field left out of `shown` is still
 * accepted when a call sends it, but tools/list never shows it. Models read tools/list, so they stop seeing a
 * deprecated field, while callers written against the old schema keep working. The SDK validates with
 * `~standard.validate` and builds the listed JSON Schema from `~standard.jsonSchema`.
 */
function withHiddenFields<T>(full: StandardSchemaWithJSON<T, T>, shown: StandardSchemaWithJSON): StandardSchemaWithJSON<T, T> {
  return { '~standard': { ...full['~standard'], jsonSchema: shown['~standard'].jsonSchema } };
}

type ToolConfig = { description: string; inputSchema?: StandardSchemaWithJSON; outputSchema?: StandardSchemaWithJSON };

/** `schema` listed with each description passed through `edit` (an emptied one left out); validation is unchanged. */
function withDescriptions(schema: StandardSchemaWithJSON, edit: (text: string) => string): StandardSchemaWithJSON {
  const walk = (node: unknown): unknown => Array.isArray(node) ? node.map(walk)
    : node && typeof node === 'object'
      ? Object.fromEntries(Object.entries(node)
        .map(([key, value]) => [key, key === 'description' && typeof value === 'string' ? edit(value) : walk(value)])
        .filter(([key, value]) => !(key === 'description' && value === '')))
      : node;
  const { jsonSchema } = schema['~standard'];
  return { '~standard': { ...schema['~standard'], jsonSchema: {
    input: (options) => walk(jsonSchema.input(options)) as never,
    output: (options) => walk(jsonSchema.output(options)) as never,
  } } };
}

/** An error result with its texts passed through `edit` (see errorWithoutTools). */
function withErrorText(result: unknown, edit: (text: string) => string): unknown {
  const { isError, content } = (result ?? {}) as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
  if (!isError || !content) return result;
  return { ...(result as object), content: content.map((item) => (item.type === 'text' ? { ...item, text: edit(item.text!) } : item)) };
}

/**
 * The file-handling tools word their inputs per transport: local paths only resolve in stdio, so over HTTP the
 * descriptions must not offer them, nor outputPath (see inputForms.ts). Each variant is built and wrapped once,
 * on first use, then cached: there are only two in practice (stdio, HTTP), whereas registerTools() runs per request.
 */
function buildTransportTools(io: IoModes) {
  // outputPath only works in stdio: over HTTP it is still accepted (the call gets the explanatory error) but not listed.
  // Typed as the full schema, so the handlers keep their argument types.
  const listed = <T extends z.ZodObject>(full: T): T =>
    io.allowFileOutput ? full : withHiddenFields(full as never, full.omit({ outputPath: true } as never) as never) as T;
  return {
    // download_template writes a local file in stdio (outputPath, or a fresh temp file by default), so it is not
    // read-only there: each call may create a new file (not idempotent), but never overwrites one. Over HTTP it
    // only reads the account.
    downloadToolHints: io.allowFileOutput
      ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
      : { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    convertDocumentDescription: convertDocumentDescriptionFor(io),
    convertDocumentInput:       listed(z.object(convertDocumentSchemaFor(io))),
    renderDocumentDescription:  renderDocumentDescriptionFor(io),
    renderDocumentInput:        listed(z.object(renderDocumentSchemaFor(io))),
    inspectTemplateDescription: inspectTemplateDescriptionFor(io),
    inspectTemplateInput:       z.object(inspectTemplateSchemaFor(io)),
    uploadTemplateDescription:  uploadTemplateDescriptionFor(io),
    uploadTemplateInput:        z.object(uploadTemplateSchemaFor(io)),
    downloadTemplateDescription: downloadTemplateDescriptionFor(io),
    downloadTemplateInput:      listed(z.object(downloadTemplateSchemaFor(io))),
    // Over HTTP, ChatGPT passes a file attached to the chat to these inputs (see attachments.ts).
    attachedFileMeta:           chatFileMeta(io, 'attachedFile'),
    attachedTemplateMeta:       chatFileMeta(io, 'attachedTemplate'),
  };
}

const transportTools = new Map<string, ReturnType<typeof buildTransportTools>>();

/** The cached transport-dependent descriptions and input schemas for these I/O modes (exported for tests). */
export function transportToolsFor(io: IoModes): ReturnType<typeof buildTransportTools> {
  const key = `${io.allowLocalPath}:${io.allowFileOutput}:${!!io.allowUploadUrl}:${!!io.allowAsync}`;
  let tools = transportTools.get(key);
  if (!tools) {
    tools = buildTransportTools(io);
    transportTools.set(key, tools);
  }
  return tools;
}

/**
 * A tool's title, repeated as annotations.title: clients read the top-level title, while Claude's connector
 * directory reads the display name from the annotation (MCP's earlier location for it). The three hints are
 * required, so every tool states them explicitly, as ChatGPT's plugin directory asks.
 */
type Hints = Omit<ToolAnnotations, 'title'> & Required<Pick<ToolAnnotations, 'readOnlyHint' | 'destructiveHint' | 'openWorldHint'>>;

/** render_document and convert_document, on both transports (see the readOnlyHint note in registerTools). */
const generationHints: Hints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

function titled(title: string, hints: Hints) {
  return { title, annotations: { title, ...hints } };
}

/** `disabledTools` (left out by MCP_ENABLED_TOOLS) are not registered: absent from tools/list, a call gets the SDK's unknown-tool error. */
export function registerTools(server: McpServer, client: CarboneClient, fileCtx: FileContext, disabledTools: ReadonlySet<ToolName> = NO_TOOLS): void {
  const io: IoModes = {
    allowLocalPath: fileCtx.allowFileInput, allowFileOutput: fileCtx.allowFileOutput,
    allowUploadUrl: !!fileCtx.uploads, allowAsync: !!fileCtx.jobs, skill: !!fileCtx.skill,
  };
  const {
    convertDocumentDescription, convertDocumentInput, renderDocumentDescription, renderDocumentInput,
    inspectTemplateDescription, inspectTemplateInput, uploadTemplateDescription, uploadTemplateInput,
    downloadTemplateDescription, downloadTemplateInput, downloadToolHints, attachedFileMeta, attachedTemplateMeta,
  } = transportToolsFor(io);
  // Every tool records its outcome for the HTTP access line (an error's text, never arguments or results). A disabled
  // tool is not registered; what the others show (descriptions, parameters, error messages) loses what names it.
  const cut = (text: string) => withoutTools(text, disabledTools);
  const registerTool = ((name: ToolName, config: ToolConfig, callback: (...args: never[]) => unknown) => {
    if (disabledTools.has(name)) return undefined;
    const handler = withOutcome(callback);
    if (!disabledTools.size) return server.registerTool(name, config as never, handler as never);
    return server.registerTool(name, {
      ...config,
      description: cut(config.description),
      ...(config.inputSchema && { inputSchema: withDescriptions(config.inputSchema, cut) }),
      ...(config.outputSchema && { outputSchema: withDescriptions(config.outputSchema, cut) }),
    } as never, (async (...args: never[]) => withErrorText(await handler(...args), (text) => errorWithoutTools(text, disabledTools))) as never);
  }) as McpServer['registerTool'];
  fileCtx = { ...fileCtx, disabledTools };
  // A call whose client declared file downloads gets its documents as files (src/server/files.ts).
  const forCall = (ctx: Parameters<NonNullable<FileContext['files']>['downloadsFor']>[0]): FileContext => {
    const downloads = fileCtx.files?.downloadsFor(ctx);
    return downloads ? { ...fileCtx, downloads } : fileCtx;
  };

  // Annotations are hints (not security boundaries): they let clients show safe/destructive
  // badges and help models reason about which tools are read-only, repeatable, or destructive.
  // - readOnlyHint:   only reads or computes: creates, updates or deletes nothing, and sends no data outside the
  //   conversation (the OpenAI Apps definition). render and convert create a document at Carbone (counted, kept until
  //   downloaded), and render can post it to a webhook, so they are not read-only, nor idempotent.
  // - idempotentHint: same args produce the same effect when repeated.
  // - destructiveHint: only meaningful when readOnlyHint is false; true for delete, and for metadata updates,
  //   which overwrite fields and can schedule a deletion (expireAt). False for upload, an owner's choice: it only
  //   adds a version (earlier ones stay and can be redeployed), and its optional expireAt can be cancelled.
  // - openWorldHint:  true for tools that reach beyond the user's Carbone account: render, convert, inspect and
  //   upload fetch user-supplied URLs, and render also downloads images listed in the data and can post the
  //   result to a webhookUrl. False for tools limited to the account, and for the local capabilities tool.
  // download_template takes per-transport hints (downloadToolHints, see buildTransportTools).

  registerTool(
    listTemplatesToolName,
    {
      ...titled('List Templates', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }),
      description: listTemplatesDescription,
      inputSchema: listTemplatesInput,
      outputSchema: listTemplatesOutput,
    },
    (args, ctx) => handleListTemplates(args, client, callOptionsFrom(ctx))
  );

  registerTool(
    convertDocumentToolName,
    {
      ...titled('Convert Document', generationHints),
      description: convertDocumentDescription,
      inputSchema: convertDocumentInput,
      ...attachedFileMeta,
    },
    (args, ctx) => handleConvertDocument(args, client, callOptionsFrom(ctx), forCall(ctx))
  );

  registerTool(
    renderDocumentToolName,
    {
      ...titled('Generate Document', generationHints),
      description: renderDocumentDescription,
      inputSchema: renderDocumentInput,
      ...attachedTemplateMeta,
    },
    (args, ctx) => handleRenderDocument(args, client, callOptionsFrom(ctx), forCall(ctx), callerIdFrom(ctx))
  );

  // Async renders only (HTTP with MCP_TICKET_SECRET and a job store): reads a result, changes nothing.
  const { jobs } = fileCtx;
  if (jobs) {
    registerTool(
      getRenderResultToolName,
      {
        ...titled('Get Render Result', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }),
        description: getRenderResultDescription,
        inputSchema: getRenderResultInput,
      },
      (args, ctx) => handleGetRenderResult(args, client, jobs, callerIdFrom(ctx), forCall(ctx).downloads)
    );
  }

  // Runs one render whose document is never fetched: nothing is written locally nor changed in the account,
  // so it is read-only and repeatable on both transports.
  registerTool(
    inspectTemplateToolName,
    {
      ...titled('Inspect Template', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }),
      description: inspectTemplateDescription,
      inputSchema: inspectTemplateInput,
      ...attachedTemplateMeta,
      outputSchema: inspectTemplateOutput,
    },
    (args, ctx) => handleInspectTemplate(args, client, callOptionsFrom(ctx), fileCtx)
  );

  registerTool(
    listCategoriesToolName,
    {
      ...titled('List Categories', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }),
      description: listCategoriesDescription,
      outputSchema: listCategoriesOutput,
    },
    (ctx) => handleListCategories({} as never, client, callOptionsFrom(ctx))
  );

  registerTool(
    listTagsToolName,
    {
      ...titled('List Tags', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }),
      description: listTagsDescription,
      outputSchema: listTagsOutput,
    },
    (ctx) => handleListTags({} as never, client, callOptionsFrom(ctx))
  );

  registerTool(
    uploadTemplateToolName,
    {
      ...titled('Upload Template', { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }),
      description: uploadTemplateDescription,
      inputSchema: uploadTemplateInput,
      ...attachedTemplateMeta,
      outputSchema: uploadTemplateOutput,
    },
    (args, ctx) => handleUploadTemplate(args, client, callOptionsFrom(ctx), fileCtx, uploadCallerFrom(ctx))
  );

  // Experimental (MCP_FILES_URL). Listed here; its calls are answered by the files extension, which can return
  // upload_required and protocol errors (a tool handler can do neither), so this handler only runs without it.
  if (fileCtx.files?.uploads) {
    registerTool(
      uploadTemplateFileToolName,
      {
        ...titled('Upload Template File', { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }),
        description: uploadTemplateFileDescription,
        inputSchema: uploadTemplateFileInput(fileCtx.maxFileBytes),
        outputSchema: uploadTemplateOutput,
      },
      () => ({ isError: true, content: [{ type: 'text' as const, text: 'File uploads are not available on this server.' }] })
    );
  }

  registerTool(
    updateTemplateMetadataToolName,
    {
      ...titled('Update Template Metadata', { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }),
      description: updateTemplateMetadataDescription,
      inputSchema: updateTemplateMetadataInput,
      outputSchema: updateTemplateMetadataOutput,
    },
    (args, ctx) => handleUpdateTemplateMetadata(args, client, callOptionsFrom(ctx))
  );

  registerTool(
    deleteTemplateToolName,
    {
      ...titled('Delete Template', { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }),
      description: deleteTemplateDescription,
      inputSchema: deleteTemplateInput,
    },
    (args, ctx) => handleDeleteTemplate(args, client, callOptionsFrom(ctx))
  );

  registerTool(
    downloadTemplateToolName,
    {
      ...titled('Download Template', downloadToolHints),
      description: downloadTemplateDescription,
      inputSchema: downloadTemplateInput,
    },
    (args, ctx) => handleDownloadTemplate(args, client, callOptionsFrom(ctx), forCall(ctx))
  );

  registerTool(
    getApiStatusToolName,
    {
      ...titled('API Status', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }),
      description: getApiStatusDescription,
      outputSchema: getApiStatusOutput,
    },
    (ctx) => handleGetApiStatus(client, callOptionsFrom(ctx))
  );

  // Reads Carbone's public examples catalog (a fixed carbone.io file, cached): sends nothing of the user's, so not open-world.
  registerTool(
    findTemplateExamplesToolName,
    {
      ...titled('Template Examples', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }),
      description: findTemplateExamplesDescription,
      inputSchema: findTemplateExamplesInput,
      outputSchema: findTemplateExamplesOutput,
    },
    (args) => handleFindTemplateExamples(args)
  );

  registerTool(
    getCapabilitiesToolName,
    {
      ...titled('Capabilities', { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }),
      description: getCapabilitiesDescription,
    },
    () => handleGetCapabilities(io, disabledTools)
  );
}
