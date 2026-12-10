import { describe, expect, it, vi } from 'vitest';
import type { CommentNode } from '../pages/comments-graph';

describe('comment branch toggle stability', () => {
    it('leaves sibling DOM alone and restores keyboard focus without scrolling', async () => {
        document.body.innerHTML = '<div id="comments-list"></div><div id="comments-status"></div>';
        const { __test__ } = await import('../pages/reader-host');
        const node = (id: string, replies: CommentNode[] = []): CommentNode => ({ ...leaf(id), replies });
        function leaf(id: string): CommentNode {
            return { id, author: 'tester', bodyMarkdown: id, bodyHtml: '<p>Text</p>', replies: [] };
        }
        const focus = vi.spyOn(HTMLElement.prototype, 'focus');
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
            top: 140, bottom: 160, x: 0, y: 140, width: 24, height: 20, left: 0, right: 24, toJSON: () => ({}),
        }));
        const scroll = vi.spyOn(window, 'scrollBy');
        try {
            __test__.renderCommentsFixture([node('root', [node('branch', [leaf('reply')]), leaf('sibling')]), leaf('next')]);
            const find = (id: string) => document.querySelector<HTMLElement>(`[data-comment-id="${id}"]`);
            const branch = () => find('branch')!.querySelector<HTMLButtonElement>(':scope > .comment-meta > .comment-toggle')!;
            const sibling = find('sibling');
            const next = find('next');
            branch().focus();
            focus.mockClear();
            branch().click();
            expect(branch().getAttribute('aria-expanded')).toBe('false');
            expect(find('reply')).toBeNull();
            expect(find('sibling')).toBe(sibling);
            expect(find('next')).toBe(next);
            expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
            expect(scroll).not.toHaveBeenCalled();
            rect.mockImplementation(function (this: HTMLElement) {
                const top = this.getAttribute('aria-expanded') === 'true' ? 172 : 140;
                return { top, bottom: top + 20, x: 0, y: top, width: 24, height: 20, left: 0, right: 24, toJSON: () => ({}) };
            });
            branch().click();
            expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 32, left: 0, behavior: 'instant' });
            expect(branch().getAttribute('aria-expanded')).toBe('true');
            expect(find('reply')).not.toBeNull();
            expect(find('sibling')).toBe(sibling);
            expect(find('branch')!.querySelector('.comment-fragment-enter')).toBeNull();
        } finally {
            focus.mockRestore();
            rect.mockRestore();
            scroll.mockRestore();
        }
    });
});

