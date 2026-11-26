import { describe, expect, it } from 'vitest';
import type { Comment } from '@figma/rest-api-spec';
import { commentNodeId, groupCommentThreads, renderCommentThreads } from '../../src/comments.js';

function comment(fields: Partial<Comment> & { id: string; created_at: string }): Comment {
	return {
		client_meta: { node_id: '1:2', node_offset: { x: 0, y: 0 } },
		file_key: 'FILE',
		user: { id: 'u1', handle: 'Ada', img_url: '' },
		message: 'text',
		order_id: null,
		reactions: [],
		...fields,
	} as Comment;
}

describe('groupCommentThreads', () => {
	const comments = [
		comment({ id: 'old', created_at: '2026-01-01T10:00:00Z', order_id: '1' }),
		comment({ id: 'new', created_at: '2026-02-01T10:00:00Z', order_id: '2' }),
		comment({ id: 'done', created_at: '2026-03-01T10:00:00Z', resolved_at: '2026-03-02T10:00:00Z' }),
		comment({ id: 'r2', parent_id: 'old', created_at: '2026-01-03T10:00:00Z' }),
		comment({ id: 'r1', parent_id: 'old', created_at: '2026-01-02T10:00:00Z' }),
		comment({ id: 'orphan', parent_id: 'gone', created_at: '2026-01-02T10:00:00Z' }),
	];

	it('keeps open threads, newest first, with replies oldest first', () => {
		const threads = groupCommentThreads(comments);
		expect(threads.map((thread) => thread.root.id)).toEqual(['new', 'old']);
		expect(threads[1]!.replies.map((reply) => reply.id)).toEqual(['r1', 'r2']);
	});

	it('includes resolved threads on request', () => {
		expect(groupCommentThreads(comments, { includeResolved: true }).map((thread) => thread.root.id)).toEqual(['done', 'new', 'old']);
	});
});

describe('commentNodeId', () => {
	it('reads the layer of a pinned comment and nothing for a canvas position', () => {
		expect(commentNodeId(comment({ id: 'a', created_at: '' }))).toBe('1:2');
		expect(commentNodeId(comment({ id: 'b', created_at: '', client_meta: { x: 1, y: 2 } }))).toBeUndefined();
	});
});

describe('renderCommentThreads', () => {
	it('lists each thread with its id, layer, replies, reactions and link', () => {
		const root = comment({
			id: '42',
			order_id: '7',
			created_at: '2026-11-23T09:16:36Z',
			message: 'Drop the licence line.',
			reactions: [{ emoji: ':white_check_mark:', created_at: '', user: { id: 'u1', handle: 'Ada', img_url: '' } }],
		});
		const reply = comment({ id: '43', parent_id: '42', created_at: '2026-11-23T10:00:00Z', message: 'Done.' });
		const lines = renderCommentThreads([{ root, replies: [reply] }], 'FILE');
		expect(lines).toEqual([
			'#7 · id 42 · Ada · 2026-11-23 09:16 · node 1:2 · open',
			'  Drop the licence line.',
			'  ↳ Ada · 2026-11-23 10:00',
			'    Done.',
			'  reactions: :white_check_mark:',
			'  https://www.figma.com/file/FILE#42',
			'',
		]);
	});

	it('says so when there is nothing open', () => {
		expect(renderCommentThreads([], 'FILE')).toEqual(['No comment threads.']);
	});
});
