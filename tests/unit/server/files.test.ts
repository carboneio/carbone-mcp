import { describe, test, expect } from 'vitest';
import { declaredFiles, FILES_EXTENSION } from '../../../src/server/files.js';

const envelope = (files: unknown, version = '2026-07-28') => ({
  'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientCapabilities': { extensions: { [FILES_EXTENSION]: files } },
});

describe('declaredFiles', () => {
  test('reads each direction the call declares', () => {
    expect(declaredFiles(envelope({ upload: {}, download: {} }))).toEqual({ upload: true, download: true });
    expect(declaredFiles(envelope({ download: {} }))).toEqual({ upload: false, download: true });
    expect(declaredFiles(envelope({}))).toEqual({ upload: false, download: false });
  });

  test('declares nothing: an older revision, no envelope, an unknown revision of the extension, a value that is no object', () => {
    for (const value of [envelope({ upload: {} }, '2025-11-25'), undefined, envelope({ upload: {}, revision: '2099-01-01' }), envelope({ upload: true }), envelope(null)]) {
      expect(declaredFiles(value)).toEqual({ upload: false, download: false });
    }
  });
});
