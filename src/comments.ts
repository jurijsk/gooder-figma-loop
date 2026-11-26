import type { Comment } from '@figma/rest-api-spec';

export interface CommentThread {
	root: Comment;
	/** Oldest first, as Figma shows them. */
	replies: Comment[];
}

export interface GroupThreadsOptions {
	/** Keep threads whose root comment is resolved. */
	includeResolved?: boolean;
}

/** Groups Figma's flat comment list into threads, newest thread first. A reply whose root is missing from the list is dropped. */
export function groupCommentThreads(comments: Comment[], opts: GroupThreadsOptions = {}): CommentThread[] {
	const threads = new Map<string, CommentThread>();
	for (const comment of comments) {
		if (comment.parent_id) continue;
		if (comment.resolved_at && !opts.includeResolved) continue;
		threads.set(comment.id, { root: comment, replies: [] });
	}
	for (const comment of comments) {
		if (!comment.parent_id) continue;
		threads.get(comment.parent_id)?.replies.push(comment);
	}
	const byTime = (a: Comment, b: Comment) => a.created_at.localeCompare(b.created_at);
	for (const thread of threads.values()) thread.replies.sort(byTime);
	return [...threads.values()].sort((a, b) => byTime(b.root, a.root));
}

/** The layer a comment is pinned to, when it is pinned to one rather than to a canvas position. */
export function commentNodeId(comment: Comment): string | undefined {
	const meta = comment.client_meta as { node_id?: string } | null | undefined;
	return meta?.node_id || undefined;
}

export function figmaCommentUrl(fileKey: string, commentId: string): string {
	return `https://www.figma.com/file/${fileKey}#${commentId}`;
}

/** Plain-text listing: one header line per thread, then its message and replies indented. */
export function renderCommentThreads(threads: CommentThread[], fileKey: string): string[] {
	if (!threads.length) return ['No comment threads.'];
	const lines: string[] = [];
	for (const { root, replies } of threads) {
		const nodeId = commentNodeId(root);
		const header = [
			root.order_id ? `#${root.order_id}` : null,
			`id ${root.id}`,
			root.user.handle,
			shortTime(root.created_at),
			nodeId ? `node ${nodeId}` : 'on the canvas',
			root.resolved_at ? 'resolved' : 'open',
		].filter((part): part is string => part !== null);
		lines.push(header.join(' · '));
		lines.push(...indent(root.message, '  '));
		for (const reply of replies) {
			lines.push(`  ↳ ${reply.user.handle} · ${shortTime(reply.created_at)}`);
			lines.push(...indent(reply.message, '    '));
		}
		const reactions = summarizeReactions(root);
		if (reactions) lines.push(`  reactions: ${reactions}`);
		lines.push(`  ${figmaCommentUrl(fileKey, root.id)}`);
		lines.push('');
	}
	return lines;
}

function summarizeReactions(comment: Comment): string {
	const counts = new Map<string, number>();
	for (const reaction of comment.reactions ?? []) counts.set(reaction.emoji, (counts.get(reaction.emoji) ?? 0) + 1);
	return [...counts].map(([emoji, count]) => (count > 1 ? `${emoji} ×${count}` : emoji)).join(' ');
}

function shortTime(iso: string): string {
	return iso.replace('T', ' ').slice(0, 16);
}

function indent(text: string, prefix: string): string[] {
	return text.split('\n').map((line) => prefix + line);
}
