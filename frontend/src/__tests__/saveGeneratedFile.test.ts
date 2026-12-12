import { afterEach, expect, it, vi } from 'vitest';
import {
  MAX_GENERATED_IMAGE_BYTES,
  MAX_PROJECT_SAVE_BYTES,
  saveGeneratedFile,
} from '../utils/saveGeneratedFile';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('uses native bytes and preserves canceled versus saved for .sami, .samina.json, and .lumina.json', async () => {
  const save = vi.fn().mockResolvedValue({ status: 'canceled' });
  Object.assign(window, { electronAPI: { saveGeneratedFile: save } });
  const blob = new Blob(['{}'], { type: 'application/json' });
  expect(await saveGeneratedFile(blob, 'art.sami', 'project')).toBe('canceled');
  expect(save.mock.calls[0][0]).toMatchObject({ filename: 'art.sami', purpose: 'project' });
  expect(await saveGeneratedFile(blob, 'art.samina.json', 'project')).toBe('canceled');
  expect(save.mock.calls[1][0]).toMatchObject({ filename: 'art.samina.json', purpose: 'project' });
  save.mockResolvedValue({ status: 'saved' });
  expect(await saveGeneratedFile(blob, 'art.lumina.json', 'project')).toBe('saved');
});
it('surfaces native errors and enforces 128 MiB image limit vs 512 MiB project limit before sending', async () => {
  const save = vi.fn().mockResolvedValue({ status: 'error', code: 'write-failed' });
  Object.assign(window, { electronAPI: { saveGeneratedFile: save } });
  await expect(saveGeneratedFile(new Blob(['x']), 'x.png', 'screenshot')).rejects.toThrow('file_save_failed');
  const largePng = new Blob(['x']);
  Object.defineProperty(largePng, 'size', { value: MAX_GENERATED_IMAGE_BYTES + 1 });
  await expect(saveGeneratedFile(largePng, 'x.png', 'screenshot')).rejects.toThrow('file_save_too_large');
  await expect(saveGeneratedFile(largePng, 'x.png', 'share-card')).rejects.toThrow('file_save_too_large');

  // 200 MiB project archive is within the 512 MiB project limit and reaches the bridge
  save.mockResolvedValueOnce({ status: 'saved' });
  const mediumProject = new Blob(['{}'], { type: 'application/json' });
  Object.defineProperty(mediumProject, 'size', { value: 200 * 1024 * 1024 });
  expect(await saveGeneratedFile(mediumProject, 'big.samina.json', 'project')).toBe('saved');

  // > 512 MiB project archive is rejected before calling bridge
  const hugeProject = new Blob(['{}'], { type: 'application/json' });
  Object.defineProperty(hugeProject, 'size', { value: MAX_PROJECT_SAVE_BYTES + 1 });
  await expect(saveGeneratedFile(hugeProject, 'huge.samina.json', 'project')).rejects.toThrow('file_save_too_large');
  expect(save).toHaveBeenCalledTimes(2);
});
it('browser starts an anchor download', async () => {
  Object.assign(window, { electronAPI: undefined });
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  expect(await saveGeneratedFile(new Blob(['x']), 'x.png', 'share-card')).toBe('download-started');
  expect(click).toHaveBeenCalledOnce();
});
