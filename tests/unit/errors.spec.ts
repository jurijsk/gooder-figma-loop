import { describe, expect, it, vi } from 'vitest';
import { explainFigmaApiError, FigmaApiError, isRetriableStatus, missingScope, withRetry } from '../../src/errors.js';

describe('FigmaApiError', () => {
	it('exposes status, body, url and composes a message', () => {
		const err = new FigmaApiError('https://api.figma.com/v1/files/x', 404, 'not found');
		expect(err.name).toBe('FigmaApiError');
		expect(err.status).toBe(404);
		expect(err.body).toBe('not found');
		expect(err.url).toContain('/v1/files/x');
		expect(err.message).toContain('404');
		expect(err.message).toContain('not found');
	});

	it('truncates long bodies in the message', () => {
		const long = 'x'.repeat(500);
		const err = new FigmaApiError('u', 500, long);
		expect(err.message.length).toBeLessThan(long.length + 100);
	});
});

describe('isRetriableStatus', () => {
	it('treats 429 and 5xx as retriable', () => {
		expect(isRetriableStatus(429)).toBe(true);
		expect(isRetriableStatus(500)).toBe(true);
		expect(isRetriableStatus(503)).toBe(true);
	});

	it('does not retry 4xx (except 429) or 2xx', () => {
		expect(isRetriableStatus(400)).toBe(false);
		expect(isRetriableStatus(401)).toBe(false);
		expect(isRetriableStatus(404)).toBe(false);
		expect(isRetriableStatus(200)).toBe(false);
	});
});

describe('withRetry', () => {
	it('returns the value on first success', async () => {
		const op = vi.fn().mockResolvedValue('ok');
		await expect(withRetry(op)).resolves.toBe('ok');
		expect(op).toHaveBeenCalledTimes(1);
	});

	it('retries retriable FigmaApiError up to maxAttempts', async () => {
		const sleep = vi.fn().mockResolvedValue(undefined);
		const op = vi
			.fn()
			.mockRejectedValueOnce(new FigmaApiError('u', 503, ''))
			.mockRejectedValueOnce(new FigmaApiError('u', 503, ''))
			.mockResolvedValueOnce('ok');
		await expect(withRetry(op, { maxAttempts: 3, baseDelayMs: 1, sleep })).resolves.toBe('ok');
		expect(op).toHaveBeenCalledTimes(3);
		expect(sleep).toHaveBeenCalledTimes(2);
	});

	it('rethrows non-retriable errors immediately', async () => {
		const op = vi.fn().mockRejectedValue(new FigmaApiError('u', 401, 'bad token'));
		await expect(withRetry(op, { maxAttempts: 5 })).rejects.toBeInstanceOf(FigmaApiError);
		expect(op).toHaveBeenCalledTimes(1);
	});

	it('gives up after maxAttempts and rethrows', async () => {
		const sleep = vi.fn().mockResolvedValue(undefined);
		const op = vi.fn().mockRejectedValue(new FigmaApiError('u', 500, ''));
		await expect(withRetry(op, { maxAttempts: 2, baseDelayMs: 1, sleep })).rejects.toBeInstanceOf(FigmaApiError);
		expect(op).toHaveBeenCalledTimes(2);
	});

	it('respects Retry-After hint in error body for 429', async () => {
		const sleep = vi.fn().mockResolvedValue(undefined);
		const op = vi
			.fn()
			.mockRejectedValueOnce(new FigmaApiError('u', 429, '{"retry_after":7}'))
			.mockResolvedValueOnce('ok');
		await withRetry(op, { maxAttempts: 2, baseDelayMs: 100, sleep });
		expect(sleep).toHaveBeenCalledWith(7000);
	});
});

describe('explainFigmaApiError', () => {
	it('names the scope a token lacks, from Figma 403 wording', () => {
		const err = new FigmaApiError('https://api.figma.com/v1/files/F/comments', 403, '{"status":403,"err":"Invalid scope(s): file_content:read. This endpoint requires the file_comments:write scope"}');
		expect(missingScope(err)).toBe('file_comments:write');
		expect(explainFigmaApiError(err)).toMatch(/lacks the scope file_comments:write.*FIGMA_LOOP_TOKEN/);
	});

	it('says an invalid or expired token is the problem', () => {
		const err = new FigmaApiError('https://api.figma.com/v1/files/F', 403, '{"status":403,"err":"Invalid token"}');
		expect(missingScope(err)).toBeUndefined();
		expect(explainFigmaApiError(err)).toMatch(/wrong or has expired/);
	});

	it('falls back to the status and body', () => {
		const err = new FigmaApiError('https://api.figma.com/v1/files/F', 400, 'bad request');
		expect(explainFigmaApiError(err)).toBe('Figma API error 400: bad request');
	});
});
