import { describe, expect, it } from 'vitest';
import type { RedditPostPayload } from '../content/reddit-extract';
import type { CommentNode } from '../pages/comments-graph';
import { buildStructuredExport } from '../pages/structured-export';

const post: RedditPostPayload = {
    title: 'An “example”, with unicode', author: 'person', subreddit: 'r/test',
    bodyMarkdown: 'first line\nsecond "quoted" line', bodyHtml: '<p>omit</p>',
    isFallback: false, postId: 'p1', url: 'https://www.reddit.com/r/test/comments/p1/example/',
};
const coverage = {
    requestedSort: 'top', requestedLimit: 100, matchesCurrentSettings: true,
    moreKnown: true, deepLoadTruncated: false,
};
const now = new Date('2026-12-10T12:00:00Z');
const comment = (id: string, bodyMarkdown: string, replies: CommentNode[] = []): CommentNode => ({
    id, bodyMarkdown, replies, author: 'user', score: -3, createdUtc: 100,
    bodyHtml: '<p>omit me</p>',
});

describe('structured thread export', () => {
    it('preserves comments and parent links in depth-first order and omits HTML', () => {
        const result = buildStructuredExport('json', post, {
            roots: [comment('a', '= unchanged JSON', [comment('b', 'child')]), comment('c', 'next root')],
            coverage,
        }, now);
        expect(result.mime).toBe('application/json;charset=utf-8');
        expect(JSON.parse(result.text)).toMatchObject({
            schemaVersion: 1, exportedAt: '2026-12-10T12:00:00.000Z',
            post: { title: post.title, bodyMarkdown: post.bodyMarkdown },
            comments: [
                { id: 'a', parentId: null, depth: 0, bodyMarkdown: '= unchanged JSON', score: -3, createdUtc: 100 },
                { id: 'b', parentId: 'a', depth: 1 },
                { id: 'c', parentId: null, depth: 0 },
            ],
            coverage: { ...coverage, loadedCommentCount: 3 },
        });
        expect(result.text).not.toContain('bodyHtml');
    });

    it('distinguishes post-only export from asking for comments when none are loaded', () => {
        expect(JSON.parse(buildStructuredExport('json', post, null, now).text)).toMatchObject({
            comments: null, coverage: null,
        });
        expect(JSON.parse(buildStructuredExport('json', post, { roots: [], coverage }, now).text)).toMatchObject({
            comments: [], coverage: { loadedCommentCount: 0 },
        });
    });

    it('writes spreadsheet-friendly UTF-8 CSV and neutralizes formula text', () => {
        const result = buildStructuredExport('csv', post, {
            roots: [comment('a', '   =1+1', [
                comment('b', '\r\n@SUM(1,2)'),
                comment('c', 'ordinary, "quote"\nnew line'),
            ])], coverage,
        }, now);
        expect(result.mime).toBe('text/csv;charset=utf-8');
        expect(result.text.charCodeAt(0)).toBe(0xfeff);
        expect(result.text).toContain('\r\n"post","p1",,,"An “example”, with unicode"');
        expect(result.text).toContain('"first line\nsecond ""quoted"" line"');
        expect(result.text).toContain(`\r\n"comment","a",,0,,"user",,-3,100,"'   =1+1"`);
        expect(result.text).toContain(`\r\n"comment","b","a",1,,"user",,-3,100,"'\r\n@SUM(1,2)"`);
        expect(result.text).toContain('"ordinary, ""quote""\nnew line"');
        expect(result.text.endsWith('\r\n')).toBe(true);
    });
});
