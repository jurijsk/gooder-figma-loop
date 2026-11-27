export class FigmaApiError extends Error {
	readonly status: number;
	readonly body: string;
	readonly url: string;

	constructor(url: string, status: number, body: string) {
		super(`Figma API ${status} for ${url}: ${body.slice(0, 200)}`);
		this.name = 'FigmaApiError';
		this.url = url;
		this.status = status;
		this.body = body;
	}
}

/** The scope Figma names when it refuses a token for lacking it ("… requires the file_comments:write scope"). */
export function missingScope(err: FigmaApiError): string | undefined {
	if (err.status !== 403) return undefined;
	return err.body.match(/requires the ([a-z_]+:[a-z_]+) scope/i)?.[1];
}

/** One message a person can act on: which scope or token to fix, or why Figma refused. */
export function explainFigmaApiError(err: FigmaApiError): string {
	const scope = missingScope(err);
	if (scope) {
		return `The Figma token lacks the scope ${scope}. Create a personal access token that includes it (Figma → Settings → Security → Personal access tokens) and put it in FIGMA_LOOP_TOKEN. gooder-figma-loop's README lists the scope each command needs.`;
	}
	if (err.status === 401 || (err.status === 403 && /invalid token|expired/i.test(err.body))) {
		return 'Figma refused the token: it is wrong or has expired (personal access tokens last at most 90 days). Create a new one (Figma → Settings → Security → Personal access tokens) and put it in FIGMA_LOOP_TOKEN.';
	}
	if (err.status === 404) {
		return `Figma found nothing at ${err.url}: the file, node or comment does not exist, or the token's account cannot open it.`;
	}
	if (err.status === 429) {
		return 'Figma refused the request for its rate limit, also after waiting and retrying. Try again later.';
	}
	return `Figma API error ${err.status}: ${err.body.slice(0, 400)}`;
}

export interface RetryOptions {
	maxAttempts?: number;
	baseDelayMs?: number;
	sleep?: (ms: number) => Promise<void>;
	/** Which HTTP statuses are worth another attempt. Defaults to {@link isRetriableStatus}. */
	retriable?: (status: number) => boolean;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function isRetriableStatus(status: number): boolean {
	return status === 429 || (status >= 500 && status <= 599);
}

export async function withRetry<T>(op: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
	const maxAttempts = opts.maxAttempts ?? 3;
	const baseDelay = opts.baseDelayMs ?? 500;
	const sleep = opts.sleep ?? defaultSleep;
	const isRetriable = opts.retriable ?? isRetriableStatus;

	let lastError: unknown;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			return await op();
		} catch (err) {
			lastError = err;
			const retriable = err instanceof FigmaApiError && isRetriable(err.status);
			if (!retriable || attempt === maxAttempts) throw err;
			const retryAfterMs = parseRetryAfter(err) ?? baseDelay * 2 ** (attempt - 1);
			await sleep(retryAfterMs);
		}
	}
	throw lastError;
}

function parseRetryAfter(err: FigmaApiError): number | undefined {
	const match = err.body.match(/retry[-_ ]?after["':\s]+(\d+)/i);
	if (!match || !match[1]) return undefined;
	const seconds = Number(match[1]);
	return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}
