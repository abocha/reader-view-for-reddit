import { describe, it, expect, vi, beforeEach } from 'vitest';

type Deferred<T> = {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (err: unknown) => void;
};

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('Loading states', () => {
    beforeEach(() => {
        vi.resetModules();
        document.body.innerHTML = `
            <button id="copy-post-md"></button>
            <button id="copy-post-comments-md"></button>
            <button id="toggle-drawer"></button>
            <button id="close-drawer"></button>
            <select id="open-mode"><option value="same-tab"></option></select>
            <div id="open-mode-toggle">
              <button class="toggle-option" data-value="same-tab" type="button" role="radio" aria-checked="true" tabindex="0">Same Tab</button>
              <button class="toggle-option" data-value="new-tab" type="button" role="radio" aria-checked="false" tabindex="-1">New Tab</button>
            </div>
            <input id="comments-depth" type="range" value="1" />
            <span id="depth-val"></span>
            <input id="comments-smart-mode" type="checkbox" checked />
            <select id="comments-limit"><option value="100" selected>100</option></select>
            <select id="comments-sort">
                <option value="best" selected>Best</option>
                <option value="top">Top</option>
            </select>
            <input id="comments-search" type="search" />
            <input id="toggle-comments-switch" type="checkbox" checked />
            <section id="comments"></section>
            <div id="comments-status"></div>
            <div id="comments-list"></div>
            <div id="comments-footer"></div>
            <div id="spike-article"></div>
            <div id="settings-drawer"></div>
        `;
        localStorage.clear();
        vi.clearAllMocks();
    });

    it('should mark copy button busy while copying and show toast', async () => {
        const clip = deferred<void>();
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: vi.fn(() => clip.promise) },
            configurable: true,
        });

        const { renderArticle, initActions } = await import('../pages/reader-host');
        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/123/post',
        } as any);

        const { default: browser } = await import('webextension-polyfill') as any;
        browser.storage.sync.get.mockResolvedValue({});

        initActions();

        const btn = document.getElementById('copy-post-md') as HTMLButtonElement;
        btn.click();

        expect(btn.disabled).toBe(true);
        expect(btn.classList.contains('is-busy')).toBe(true);
        expect(btn.getAttribute('aria-busy')).toBe('true');

        clip.resolve();
        await Promise.resolve();
        await Promise.resolve();

        expect(btn.disabled).toBe(false);
        expect(btn.classList.contains('is-busy')).toBe(false);
        expect(btn.getAttribute('aria-busy')).toBeNull();

        const toast = document.getElementById('__rvrr_toast');
        expect(toast).not.toBeNull();
        expect(toast?.getAttribute('role')).toBe('status');
        expect(toast?.getAttribute('aria-live')).toBe('polite');
    });

    it('should render retry action when comments fail to load', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');

        (globalThis.fetch as any) = vi
            .fn()
            .mockResolvedValueOnce({ ok: false, status: 500 })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => [
                    { kind: 'Listing', data: { children: [] } },
                    { kind: 'Listing', data: { children: [] } },
                ],
            });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/123/post',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));

        const status = document.getElementById('comments-status') as HTMLElement;
        expect(status.textContent).toContain('Failed to load comments.');

        const retry = status.querySelector('button') as HTMLButtonElement | null;
        expect(retry?.textContent).toBe('Retry');

        retry?.click();
        await new Promise(r => setTimeout(r, 0));

        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    });

    it('restarts an interrupted sort when showing comments, but keeps a successful empty result', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');
        const { default: browser } = await import('webextension-polyfill');
        vi.mocked(browser.runtime.sendMessage).mockImplementation(async () => ({ hit: false }));
        const interrupted = deferred<Response>();
        const listing = (...ids: string[]) => ({
            ok: true,
            json: async () => [null, { data: { children: ids.map(id => ({
                kind: 't1', data: { id, author: 'tester', body: id, body_html: '<p>test</p>', score: 5 },
            })) } }],
        });
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(listing('initial'))
            .mockReturnValueOnce(interrupted.promise)
            .mockResolvedValueOnce(listing());
        vi.stubGlobal('fetch', fetchMock);
        try {
            renderArticle({
                title: 'Post', author: 'me', subreddit: 'r/test', bodyHtml: '', bodyMarkdown: '',
                url: 'https://www.reddit.com/r/test/comments/123/post/', isFallback: false,
                permalink: '/r/test/comments/123/post/',
            });
            const toggle = document.querySelector<HTMLInputElement>('#toggle-comments-switch')!;
            const sort = document.querySelector<HTMLSelectElement>('#comments-sort')!;
            const setVisible = (visible: boolean) => {
                toggle.checked = visible;
                toggle.dispatchEvent(new Event('change'));
            };
            initCommentsUI();
            await vi.waitFor(() => expect(document.querySelector('[data-comment-id="initial"]')).not.toBeNull());
            sort.value = 'top';
            sort.dispatchEvent(new Event('change'));
            await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
            expect(sort.disabled).toBe(true);
            setVisible(false);
            expect(sort.disabled).toBe(false);
            expect(fetchMock.mock.calls[1]?.[1]?.signal.aborted).toBe(true);
            setVisible(true);
            await vi.waitFor(() => expect(sort.disabled).toBe(false));
            expect(fetchMock).toHaveBeenCalledTimes(3);
            expect(new URL(fetchMock.mock.calls[2]![0]).searchParams.get('sort')).toBe('top');
            const status = document.getElementById('comments-status')!;
            expect(status.textContent).toContain('Showing 0');
            interrupted.resolve(listing('stale') as Response);
            await Promise.resolve();
            expect(document.querySelector('[data-comment-id="stale"]')).toBeNull();

            setVisible(false);
            setVisible(true);
            expect(fetchMock).toHaveBeenCalledTimes(3);
            expect(sort.disabled).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('should keep existing comments when load-more fails', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');

        (globalThis.fetch as any) = vi
            .fn()
            .mockResolvedValueOnce({
                ok: true,
                json: async () => [
                    { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 2 } }] } },
                    {
                        kind: 'Listing',
                        data: {
                            children: [
                                {
                                    kind: 't1',
                                    data: {
                                        id: 'c1',
                                        author: 'tester',
                                        body: 'Hello',
                                        body_html: '<p>Hello</p>',
                                        score: 3,
                                        replies: '',
                                    },
                                },
                                { kind: 'more', data: {} },
                            ],
                        },
                    },
                ],
            })
            .mockResolvedValueOnce({ ok: false, status: 500 });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/123/post',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));

        const listEl = document.getElementById('comments-list') as HTMLElement;
        expect(listEl.querySelectorAll('.comment').length).toBeGreaterThan(0);

        const loadMore = document.querySelector('button[data-role="load-more-comments"]') as HTMLButtonElement | null;
        loadMore?.click();
        await new Promise(r => setTimeout(r, 0));

        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        expect(listEl.querySelectorAll('.comment').length).toBeGreaterThan(0);
    });

    it('should keep existing comments visible when a filter refresh fails', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');

        (globalThis.fetch as any) = vi
            .fn()
            .mockResolvedValueOnce({
                ok: true,
                json: async () => [
                    { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 2 } }] } },
                    {
                        kind: 'Listing',
                        data: {
                            children: [
                                {
                                    kind: 't1',
                                    data: {
                                        id: 'c1',
                                        author: 'tester',
                                        body: 'Hello',
                                        body_html: '<p>Hello</p>',
                                        score: 3,
                                        replies: '',
                                    },
                                },
                            ],
                        },
                    },
                ],
            })
            .mockResolvedValueOnce({ ok: false, status: 500 });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/123/post',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));

        const listEl = document.getElementById('comments-list') as HTMLElement;
        expect(listEl.querySelectorAll('.comment').length).toBeGreaterThan(0);

        const sortEl = document.getElementById('comments-sort') as HTMLSelectElement;
        sortEl.value = 'top';
        sortEl.dispatchEvent(new Event('change'));
        await new Promise(r => setTimeout(r, 0));

        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        expect(listEl.querySelectorAll('.comment').length).toBeGreaterThan(0);
        const status = document.getElementById('comments-status') as HTMLElement;
        expect(status.textContent).toContain('Failed to load comments.');
    });

    it('should cache marker hasMore independently from nested placeholders', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');
        const { default: browser } = await import('webextension-polyfill') as any;

        const cacheWrite = deferred<{ ok: boolean }>();
        (browser.runtime.sendMessage as any).mockImplementation(async (msg: any) => {
            if (msg?.type === 'COMMENTS_CACHE_GET') return { hit: false };
            if (msg?.type === 'COMMENTS_CACHE_SET') return cacheWrite.promise;
            return undefined;
        });

        (globalThis.fetch as any) = vi.fn().mockResolvedValueOnce({
            ok: true,
            json: async () => [
                { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 2 } }] } },
                {
                    kind: 'Listing',
                    data: {
                        children: [
                            {
                                kind: 't1',
                                data: {
                                    id: 'c1',
                                    author: 'tester',
                                    body: 'Hello',
                                    body_html: '<p>Hello</p>',
                                    score: 3,
                                    replies: {
                                        data: {
                                            children: [{ kind: 'more', data: { children: ['c2'] } }],
                                        },
                                    },
                                },
                            },
                        ],
                    },
                },
            ],
        });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/comments/123/post',
            postId: '123',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        const cacheSetCall = (browser.runtime.sendMessage as any).mock.calls
            .map((args: any[]) => args[0])
            .find((msg: any) => msg?.type === 'COMMENTS_CACHE_SET');
        expect(cacheSetCall).toBeTruthy();
        expect(cacheSetCall.value.hasMore).toBe(false);
        expect(cacheSetCall.value.hasMoreMarker).toBe(false);
        expect(cacheSetCall.value.rootMoreChildrenIds).toEqual([]);
        expect(document.querySelector('[data-comment-id="c1"]')).not.toBeNull();
        expect((document.getElementById('comments-sort') as HTMLSelectElement).disabled).toBe(false);
        cacheWrite.resolve({ ok: true });
    });

    it('should resolve branch placeholders via "Load more ... from Reddit"', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');

        (globalThis.fetch as any) = vi
            .fn()
            .mockResolvedValueOnce({
                ok: true,
                json: async () => [
                    { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 3 } }] } },
                    {
                        kind: 'Listing',
                        data: {
                            children: [
                                {
                                    kind: 't1',
                                    data: {
                                        id: 'c1',
                                        author: 'parent',
                                        body: 'Parent',
                                        body_html: '<p>Parent</p>',
                                        score: 5,
                                        replies: {
                                            data: {
                                                children: [
                                                    { kind: 'more', data: { children: ['c2'] } },
                                                ],
                                            },
                                        },
                                    },
                                },
                            ],
                        },
                    },
                ],
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    json: {
                        data: {
                            things: [
                                {
                                    kind: 't1',
                                    data: {
                                        id: 'c2',
                                        parent_id: 't1_c1',
                                        author: 'child',
                                        body: 'Deep child',
                                        body_html: '<p>Deep child</p>',
                                        score: 3,
                                        replies: '',
                                    },
                                },
                            ],
                        },
                    },
                }),
            });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/comments/123/post',
            postId: '123',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        const buttons = Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
        const loadBranch = buttons.find(btn => btn.textContent?.includes('Load 1 more reply from Reddit'));
        expect(loadBranch).toBeTruthy();

        loadBranch?.click();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        const secondUrl = String((globalThis.fetch as any).mock.calls[1]?.[0] || '');
        expect(secondUrl).toContain('/api/morechildren.json');

        const listEl = document.getElementById('comments-list') as HTMLElement;
        expect(listEl.textContent).toContain('Deep child');
    });

    it('should not re-show comments when hidden during an in-flight load', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');
        const deferredFetch = deferred<any>();
        (globalThis.fetch as any) = vi.fn(() => deferredFetch.promise);

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/123/post',
        } as any);

        initCommentsUI();

        const toggle = document.getElementById('toggle-comments-switch') as HTMLInputElement;
        const section = document.getElementById('comments') as HTMLElement;
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));

        deferredFetch.resolve({
            ok: true,
            json: async () => [
                { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 0 } }] } },
                { kind: 'Listing', data: { children: [] } },
            ],
        });

        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        expect(section.hidden).toBe(true);
    });

    it('should clear search status after query is removed', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');
        (globalThis.fetch as any) = vi.fn().mockResolvedValueOnce({
            ok: true,
            json: async () => [
                { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 1 } }] } },
                {
                    kind: 'Listing',
                    data: {
                        children: [
                            {
                                kind: 't1',
                                data: {
                                    id: 'c1',
                                    author: 'tester',
                                    body: 'alpha beta',
                                    body_html: '<p>alpha beta</p>',
                                    score: 3,
                                    replies: '',
                                },
                            },
                        ],
                    },
                },
            ],
        });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/comments/123/post',
            postId: '123',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        const search = document.getElementById('comments-search') as HTMLInputElement;
        const status = document.getElementById('comments-status') as HTMLElement;

        search.value = 'alpha';
        search.dispatchEvent(new Event('input'));
        expect(status.textContent).not.toContain('Found 1 matching comment');
        await vi.waitFor(() => expect(status.textContent).toContain('Found 1 matching comment in 1 thread.'));

        search.value = '';
        search.dispatchEvent(new Event('input'));
        await vi.waitFor(() => expect(status.textContent).not.toContain('Found 1 matching comment'));
        expect(status.textContent).not.toContain('No comments match');
        expect(status.textContent).toContain('Showing 1 comments.');
    });

    it('should clear no-results search status after query is removed', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');
        (globalThis.fetch as any) = vi.fn().mockResolvedValueOnce({
            ok: true,
            json: async () => [
                { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 1 } }] } },
                {
                    kind: 'Listing',
                    data: {
                        children: [
                            {
                                kind: 't1',
                                data: {
                                    id: 'c1',
                                    author: 'tester',
                                    body: 'alpha beta',
                                    body_html: '<p>alpha beta</p>',
                                    score: 3,
                                    replies: '',
                                },
                            },
                        ],
                    },
                },
            ],
        });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/comments/123/post',
            postId: '123',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        const search = document.getElementById('comments-search') as HTMLInputElement;
        const status = document.getElementById('comments-status') as HTMLElement;

        search.value = 'nope';
        search.dispatchEvent(new Event('input'));
        await vi.waitFor(() => expect(status.textContent).toContain('No comments match "nope".'));

        search.value = '';
        search.dispatchEvent(new Event('input'));
        await vi.waitFor(() => expect(status.textContent).not.toContain('No comments match'));
        expect(status.textContent).toContain('Showing 1 comments.');
    });

    it('should refresh highlight marks when search query changes with same matched tree', async () => {
        const { renderArticle, initCommentsUI } = await import('../pages/reader-host');
        (globalThis.fetch as any) = vi.fn().mockResolvedValueOnce({
            ok: true,
            json: async () => [
                { kind: 'Listing', data: { children: [{ kind: 't3', data: { num_comments: 1 } }] } },
                {
                    kind: 'Listing',
                    data: {
                        children: [
                            {
                                kind: 't1',
                                data: {
                                    id: 'c1',
                                    author: 'tester',
                                    body: 'alpha beta',
                                    body_html: '<p>alpha beta</p>',
                                    score: 3,
                                    replies: '',
                                },
                            },
                        ],
                    },
                },
            ],
        });

        renderArticle({
            title: 'Post',
            author: 'me',
            subreddit: 'r/test',
            bodyHtml: '',
            bodyMarkdown: 'md',
            url: 'http://test.com',
            isFallback: false,
            permalink: '/r/test/comments/123/post',
            postId: '123',
        } as any);

        initCommentsUI();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        const search = document.getElementById('comments-search') as HTMLInputElement;
        const listEl = document.getElementById('comments-list') as HTMLElement;

        search.value = 'alpha';
        search.dispatchEvent(new Event('input'));
        await vi.waitFor(() => expect(listEl.querySelector('mark.comment-search-hit')?.textContent).toBe('alpha'));

        search.value = 'not a match';
        search.dispatchEvent(new Event('input'));
        search.value = 'beta';
        search.dispatchEvent(new Event('input'));
        expect(listEl.querySelector('mark.comment-search-hit')?.textContent).toBe('alpha');
        await vi.waitFor(() => expect(listEl.querySelector('mark.comment-search-hit')?.textContent).toBe('beta'));
        const hits = Array.from(listEl.querySelectorAll('mark.comment-search-hit')).map(node => (node.textContent || '').toLowerCase());
        expect(hits).toContain('beta');
        expect(hits).not.toContain('alpha');
    });
});
