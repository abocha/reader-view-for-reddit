import type { RedditPostPayload } from '../content/reddit-extract';
import type { CommentNode } from './comments-graph';

export type StructuredExportFormat = 'json' | 'csv';

export type ExportCoverage = {
    requestedSort: string;
    requestedLimit: number;
    matchesCurrentSettings: boolean;
    moreKnown: boolean;
    deepLoadTruncated: boolean;
};

type ExportComment = {
    id: string;
    parentId: string | null;
    depth: number;
    author: string;
    score: number | null;
    createdUtc: number | null;
    bodyMarkdown: string;
};

function flattenComments(roots: CommentNode[]): ExportComment[] {
    const output: ExportComment[] = [];
    const stack: Array<{ nodes: CommentNode[]; index: number; parentId: string | null }> = [
        { nodes: roots, index: 0, parentId: null },
    ];
    while (stack.length) {
        const frame = stack[stack.length - 1]!;
        if (frame.index >= frame.nodes.length) {
            stack.pop();
            continue;
        }
        const node = frame.nodes[frame.index++]!;
        output.push({
            id: node.id,
            parentId: frame.parentId,
            depth: stack.length - 1,
            author: node.author,
            score: node.score ?? null,
            createdUtc: node.createdUtc ?? null,
            bodyMarkdown: node.bodyMarkdown,
        });
        if (node.replies.length) stack.push({ nodes: node.replies, index: 0, parentId: node.id });
    }
    return output;
}

type CsvCell = string | number | boolean | null | undefined;

// Quoting handles CSV structure, not formulas. Prefix spreadsheet-sensitive text
// without changing genuine numeric cells (for example a negative comment score).
function csvCell(value: CsvCell): string {
    if (value == null) return '';
    if (typeof value !== 'string') return String(value);
    // Disable the lint rule for the intentional leading-control-character check.
    // eslint-disable-next-line no-control-regex
    const safeValue = /^[\t\r\n]|^[\s\u0000-\u001f]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/u.test(value) ? "'" + value : value;
    return '"' + safeValue.replace(/"/g, '""') + '"';
}

const CSV_COLUMNS = [
    'kind', 'id', 'parent_id', 'depth', 'title', 'author', 'subreddit', 'score',
    'created_utc', 'body_markdown', 'url', 'link_url', 'exported_at', 'comments_included',
    'loaded_comment_count', 'requested_sort', 'requested_limit', 'matches_current_settings',
    'more_known', 'deep_load_truncated',
];

export function buildStructuredExport(
    format: StructuredExportFormat,
    post: RedditPostPayload,
    comments: { roots: CommentNode[]; coverage: ExportCoverage } | null,
    now = new Date(),
): { mime: string; text: string } {
    const rows = comments ? flattenComments(comments.roots) : [];
    const exportedAt = now.toISOString();
    const coverage = comments?.coverage;

    if (format === 'json') {
        return {
            mime: 'application/json;charset=utf-8',
            text: JSON.stringify({
                schemaVersion: 1,
                exportedAt,
                post: {
                    id: post.postId ?? null,
                    title: post.title,
                    author: post.author,
                    subreddit: post.subreddit,
                    url: post.url,
                    permalink: post.permalink ?? null,
                    linkUrl: post.linkUrl ?? null,
                    bodyMarkdown: post.bodyMarkdown,
                    score: post.score ?? null,
                    isFallback: post.isFallback,
                    nsfw: post.nsfw ?? null,
                    spoiler: post.spoiler ?? null,
                },
                comments: coverage ? rows : null,
                coverage: coverage ? { ...coverage, loadedCommentCount: rows.length } : null,
            }, null, 2) + '\n',
        };
    }

    const postRow: CsvCell[] = [
        'post', post.postId, null, null, post.title, post.author, post.subreddit, post.score,
        null, post.bodyMarkdown, post.url, post.linkUrl, exportedAt, Boolean(coverage),
        coverage ? rows.length : null, coverage?.requestedSort, coverage?.requestedLimit,
        coverage?.matchesCurrentSettings, coverage?.moreKnown, coverage?.deepLoadTruncated,
    ];
    const output = [CSV_COLUMNS.join(','), postRow.map(csvCell).join(',')];
    for (const row of rows) {
        const cells: CsvCell[] = [
            'comment', row.id, row.parentId, row.depth, null, row.author, null, row.score,
            row.createdUtc, row.bodyMarkdown,
        ];
        while (cells.length < CSV_COLUMNS.length) cells.push(null);
        output.push(cells.map(csvCell).join(','));
    }
    return { mime: 'text/csv;charset=utf-8', text: '\uFEFF' + output.join('\r\n') + '\r\n' };
}
