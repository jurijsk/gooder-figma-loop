import { describe, expect, it } from 'vitest';
import { isFigmaUrl, looksLikeNodeIds, parseFigmaUrl } from '../../src/urls.js';

describe('isFigmaUrl', () => {
	it('accepts figma.com + subdomains', () => {
		expect(isFigmaUrl('https://www.figma.com/design/abc/x')).toBe(true);
		expect(isFigmaUrl('https://figma.com/design/abc/x')).toBe(true);
	});
	it('rejects non-figma hosts', () => {
		expect(isFigmaUrl('https://example.com/design/abc/x')).toBe(false);
		expect(isFigmaUrl('https://notfigma.com/x')).toBe(false);
	});
	it('rejects non-URL strings', () => {
		expect(isFigmaUrl('87:3137')).toBe(false);
		expect(isFigmaUrl('')).toBe(false);
	});
});

describe('parseFigmaUrl — design file', () => {
	it('extracts fileKey, node id, and filename from a canonical URL', () => {
		const info = parseFigmaUrl('https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Example?node-id=87-3137&t=abc');
		expect(info).not.toBeNull();
		expect(info!.kind).toBe('design');
		expect(info!.fileKey).toBe('AbCdEfGhIjKlMnOpQrStUv');
		expect(info!.nodeIds).toEqual(['87:3137']);
		expect(info!.fileName).toBe('Example');
	});

	it('normalizes dash ids to colon form', () => {
		const info = parseFigmaUrl('https://www.figma.com/design/ABC/x?node-id=750-2556');
		expect(info!.nodeIds).toEqual(['750:2556']);
	});

	it('supports multiple comma-separated node-ids', () => {
		const info = parseFigmaUrl('https://www.figma.com/design/ABC/x?node-id=1-2,3-4');
		expect(info!.nodeIds).toEqual(['1:2', '3:4']);
	});

	it('returns an empty nodeIds array when no node-id is present', () => {
		const info = parseFigmaUrl('https://www.figma.com/design/ABC/x');
		expect(info!.nodeIds).toEqual([]);
	});
});

describe('parseFigmaUrl — alternate shapes', () => {
	it('accepts legacy /file/ path', () => {
		const info = parseFigmaUrl('https://www.figma.com/file/ABC/Old?node-id=1-2');
		expect(info!.kind).toBe('file');
		expect(info!.fileKey).toBe('ABC');
		expect(info!.nodeIds).toEqual(['1:2']);
	});
	it('accepts FigJam /board/ path', () => {
		const info = parseFigmaUrl('https://www.figma.com/board/BKEY/Whiteboard');
		expect(info!.kind).toBe('board');
		expect(info!.fileKey).toBe('BKEY');
	});
	it('accepts Figma Make /make/ path', () => {
		const info = parseFigmaUrl('https://www.figma.com/make/MKEY/AiThing');
		expect(info!.kind).toBe('make');
		expect(info!.fileKey).toBe('MKEY');
	});
	it('uses the branch key when /design/:key/branch/:branchKey/ is present', () => {
		const info = parseFigmaUrl('https://www.figma.com/design/MAIN/branch/BRANCHKEY/File?node-id=1-2');
		expect(info!.branchKey).toBe('BRANCHKEY');
		expect(info!.fileKey).toBe('BRANCHKEY');
		expect(info!.nodeIds).toEqual(['1:2']);
	});
});

describe('parseFigmaUrl — invalid input', () => {
	it('returns null for non-figma hosts', () => {
		expect(parseFigmaUrl('https://example.com/design/abc/x')).toBeNull();
	});
	it('returns null for unrecognized kinds', () => {
		expect(parseFigmaUrl('https://www.figma.com/unknown/ABC')).toBeNull();
	});
	it('returns null for malformed URLs', () => {
		expect(parseFigmaUrl('not a url')).toBeNull();
		expect(parseFigmaUrl('')).toBeNull();
	});
	it('returns null for /design with no key', () => {
		expect(parseFigmaUrl('https://www.figma.com/design/')).toBeNull();
	});
});

describe('looksLikeNodeIds', () => {
	it('accepts colon and dash forms, singular and comma-separated', () => {
		expect(looksLikeNodeIds('87:3137')).toBe(true);
		expect(looksLikeNodeIds('87-3137')).toBe(true);
		expect(looksLikeNodeIds('87:3137,94-11005')).toBe(true);
	});
	it('accepts instance-id prefixes', () => {
		expect(looksLikeNodeIds('I108:2937;84:29448')).toBe(true);
	});
	it('rejects URLs and free-form text', () => {
		expect(looksLikeNodeIds('https://www.figma.com/design/abc/x')).toBe(false);
		expect(looksLikeNodeIds('hello')).toBe(false);
		expect(looksLikeNodeIds('')).toBe(false);
	});
});
