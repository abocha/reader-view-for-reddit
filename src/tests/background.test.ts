
import { describe, it, expect, vi, beforeEach } from 'vitest';
import browser from 'webextension-polyfill';
import type { Tabs } from 'webextension-polyfill';
import { processTab, getOpenMode, openHostPage, openHostPagePending, openReaderViewForUrl } from '../background/index';

// Mock the extraction import if necessary, but processTab only calls keys.
// However, processTab imports extractRedditPost. We need to spy on executeScript return value.

describe('Background Script', () => {

    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('getOpenMode', () => {
        it('should return "new-tab" when stored value is new-tab', async () => {
            (browser.storage.sync.get as any).mockResolvedValue({ openMode: 'new-tab' });
            const mode = await getOpenMode();
            expect(mode).toBe('new-tab');
        });

        it('should default to "same-tab"', async () => {
            (browser.storage.sync.get as any).mockResolvedValue({});
            const mode = await getOpenMode();
            expect(mode).toBe('same-tab');
        });
    });

    describe('processTab', () => {
        it('should open the pending new-tab host before extraction completes', async () => {
            const tab = { id: 100, url: 'https://www.reddit.com/r/foo/comments/pending1/test_post/' } as any;
            let resolveFetch!: (value: unknown) => void;
            (globalThis.fetch as any).mockReturnValue(new Promise(resolve => {
                resolveFetch = resolve;
            }));
            (browser.storage.sync.get as any).mockResolvedValue({ openMode: 'new-tab' });
            (browser.runtime.getURL as any).mockReturnValue('moz-extension://abc/pages/reader-host.html');

            const processing = processTab(tab);
            await vi.waitFor(() => expect(browser.tabs.create).toHaveBeenCalledOnce());
            expect(globalThis.fetch).toHaveBeenCalledOnce();

            resolveFetch({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    data: { children: [{ data: { id: 'pending1', title: 'Test', permalink: '/r/foo/comments/pending1/test_post/' } }] },
                }),
            });
            await processing;
        });

        it('should successfuly extract and open host page', async () => {
            const tab = { id: 101, url: 'https://www.reddit.com/r/foo/comments/abc123/test_post/' } as any;

            // Mock JSON extraction from background fetch
            (globalThis.fetch as any).mockResolvedValue({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    data: {
                        children: [
                            {
                                kind: 't3',
                                data: {
                                    title: 'Test Post',
                                    author: 'me',
                                    subreddit_name_prefixed: 'r/foo',
                                    selftext: '',
                                    selftext_html: '',
                                    permalink: '/r/foo/comments/abc123/test_post/',
                                    id: 'abc123',
                                },
                            },
                        ],
                    },
                }),
            });

            // Mock open mode
            (browser.storage.sync.get as any).mockResolvedValue({ openMode: 'same-tab' });

            // Mock runtime URL
            (browser.runtime.getURL as any).mockReturnValue('moz-extension://abc/pages/reader-host.html');

            await processTab(tab);

            // 1. Verify JSON fetch path (no executeScript)
            expect(globalThis.fetch).toHaveBeenCalledTimes(1);
            expect(browser.scripting.executeScript).not.toHaveBeenCalled();

            // 2. Verify Session Storage (Token)
            expect(browser.storage.session.set).toHaveBeenCalled();
            // Check that a token was generated (random keys)
            const storeArgs = (browser.storage.session.set as any).mock.calls[0][0];
            const token = Object.keys(storeArgs)[0];
            expect(storeArgs[token].title).toBe('Test Post');

            // 3. Verify Tab Update (Same Tab mode)
            expect(browser.tabs.update).toHaveBeenCalledWith(101, {
                url: expect.stringContaining(`moz-extension://abc/pages/reader-host.html#token=${token}`),
                active: true
            });
        });

        it('should handle extraction failure', async () => {
            const tab = { id: 102, url: 'https://reddit.com/bad' } as any;

            (browser.scripting.executeScript as any).mockResolvedValue([
                {
                    result: { ok: false, error: 'Not a post' }
                }
            ]);
            (browser.runtime.getURL as any).mockReturnValue('host.html');
            (browser.storage.sync.get as any).mockResolvedValue({ openMode: 'same-tab' });

            await processTab(tab);

            // Should redirect to error page
            expect(browser.tabs.update).toHaveBeenCalledWith(102, expect.objectContaining({
                url: expect.stringContaining('#mode=error')
            }));
        });

        it('should report new-tab extraction failure in the pending host', async () => {
            const tab = { id: 103, url: 'https://reddit.com/bad' } as any;
            (browser.scripting.executeScript as any).mockResolvedValue([{ result: { ok: false, error: 'Not a post' } }]);
            (browser.runtime.getURL as any).mockReturnValue('host.html');
            (browser.storage.sync.get as any).mockResolvedValue({ openMode: 'new-tab' });

            vi.mocked(browser.runtime.sendMessage).mockRejectedValueOnce(new Error('Host not listening yet'));
            await processTab(tab);

            const message = vi.mocked(browser.runtime.sendMessage).mock.calls[0]?.[0] as { traceId: string };
            expect(browser.storage.session.set).toHaveBeenCalledWith({
                [`pending_token:${message.traceId}`]: { error: 'Not a post', createdAt: expect.any(Number) },
            });
            expect(browser.tabs.create).toHaveBeenCalledOnce();
            expect(browser.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
                type: 'HOST_PAYLOAD_ERROR',
                error: 'Not a post',
            }));
        });
    });

    describe('openHostPage', () => {
        it('should open in new tab if requested', async () => {
            (browser.runtime.getURL as any).mockReturnValue('host.html');

            await openHostPage(1, 'token123', 'new-tab');

            expect(browser.tabs.create).toHaveBeenCalledWith({
                url: expect.stringContaining('host.html#token=token123'),
                active: true
            });
            expect(browser.tabs.update).not.toHaveBeenCalled();
        });

        it('reuses a URL payload across link opens, host reload and the toolbar', async () => {
            const url = 'https://www.reddit.com/r/test/comments/cacheabc/test/';
            vi.mocked(browser.storage.sync.get).mockResolvedValueOnce({ openMode: 'same-tab' });
            vi.mocked(fetch).mockResolvedValueOnce({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    data: { children: [{ data: { id: 'cacheabc', title: 'Cached', permalink: '/r/test/comments/cacheabc/test/' } }] },
                }),
            } as Response);
            vi.resetModules();
            await import('../background/index');
            const listener = vi.mocked(browser.runtime.onMessage.addListener).mock.calls.at(-1)![0] as (msg: unknown) => Promise<unknown>;
            const background = await import('../background/index');

            await background.openReaderViewForUrl(url);
            await background.openReaderViewForUrl(url);
            await listener({ type: 'HOST_PAYLOAD_REQUEST', traceId: 'cache-test', url });
            await background.processTab({ id: 601, url } as Tabs.Tab);

            expect(fetch).toHaveBeenCalledOnce();
            expect(browser.scripting.executeScript).not.toHaveBeenCalled();
            expect(browser.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
                type: 'HOST_PAYLOAD_READY', traceId: 'cache-test',
            }));
            expect(browser.tabs.update).toHaveBeenCalledWith(601, expect.objectContaining({ url: expect.stringContaining('#token=') }));
        });

        it('does not serve a toolbar DOM fallback to a later URL-only reader', async () => {
            const url = 'https://www.reddit.com/r/test/comments/container123/test/';
            vi.mocked(browser.storage.sync.get).mockResolvedValueOnce({ openMode: 'same-tab' });
            vi.mocked(fetch)
                .mockRejectedValueOnce(new Error('JSON unavailable'))
                .mockResolvedValueOnce({
                    ok: true, status: 200,
                    text: async () => JSON.stringify({
                        data: { children: [{ data: { id: 'container123', title: 'Background post', permalink: '/r/test/comments/container123/test/' } }] },
                    }),
                } as Response);
            vi.mocked(browser.scripting.executeScript).mockResolvedValueOnce([
                { frameId: 0, result: { ok: true, payload: { title: 'Tab content' } } },
            ]);
            await processTab({ id: 602, url } as Tabs.Tab);
            await openReaderViewForUrl(url);

            expect(fetch).toHaveBeenCalledTimes(2);
            expect(browser.scripting.executeScript).toHaveBeenCalledOnce();
        });

        it('extracts from a fallback tab that completed before the listener was installed', async () => {
            vi.mocked(browser.tabs.create)
                .mockResolvedValueOnce({ id: 201 } as Tabs.Tab)
                .mockResolvedValueOnce({ id: 202 } as Tabs.Tab);
            vi.mocked(browser.tabs.get).mockResolvedValueOnce({ id: 202, status: 'complete' } as Tabs.Tab);
            vi.mocked(fetch).mockRejectedValueOnce(new Error('JSON unavailable'));
            vi.mocked(browser.scripting.executeScript).mockResolvedValueOnce([
                { frameId: 0, result: { ok: true, payload: { title: 'Fallback' } } },
            ]);

            await openReaderViewForUrl('https://www.reddit.com/r/test/comments/fallback1/test/');

            expect(browser.tabs.get).toHaveBeenCalledWith(202);
            expect(browser.tabs.onUpdated.addListener).toHaveBeenCalledOnce();
            expect(browser.tabs.onUpdated.removeListener).toHaveBeenCalledOnce();
            expect(browser.scripting.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 202 } }));
            expect(browser.tabs.remove).toHaveBeenCalledWith(202);
        });

        it('opens the pending shell without waiting for a tab status event', async () => {
            vi.mocked(browser.runtime.getURL).mockReturnValue('host.html');
            vi.mocked(browser.tabs.create).mockResolvedValue({ id: 104, status: 'loading' } as Tabs.Tab);

            await openHostPagePending('trace-1', 'https://reddit.com/r/test');

            expect(browser.tabs.create).toHaveBeenCalledOnce();
            expect(browser.tabs.onUpdated.addListener).not.toHaveBeenCalled();
        });
    });
});
