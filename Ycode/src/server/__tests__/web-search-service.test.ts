import { afterEach, describe, expect, test } from 'bun:test'
import { searchWeb } from '../services/webSearchService.js'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('webSearchService', () => {
  test('searches Bing RSS before falling back to other providers', async () => {
    const urls: string[] = []
    globalThis.fetch = async (url) => {
      urls.push(String(url))
      return new Response([
        '<?xml version="1.0" encoding="utf-8" ?>',
        '<rss><channel>',
        '<item>',
        '<title><![CDATA[今日新闻]]></title>',
        '<link>https://example.com/news</link>',
        '<description><![CDATA[来自 Bing 的摘要 &amp; 详情]]></description>',
        '</item>',
        '</channel></rss>',
      ].join(''), {
        status: 200,
        headers: { 'content-type': 'application/rss+xml' },
      })
    }

    const results = await searchWeb({
      query: '今日新闻',
      maxResults: 5,
      signal: new AbortController().signal,
    })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('https://cn.bing.com/search')
    expect(results).toEqual([{
      title: '今日新闻',
      url: 'https://example.com/news',
      snippet: '来自 Bing 的摘要 & 详情',
    }])
  })

  test('falls back to DuckDuckGo when Bing is unavailable', async () => {
    const urls: string[] = []
    globalThis.fetch = async (url) => {
      urls.push(String(url))
      if (String(url).includes('cn.bing.com')) {
        return new Response('blocked', { status: 502 })
      }
      return Response.json({
        RelatedTopics: [{
          Text: 'Fallback result - DuckDuckGo summary',
          FirstURL: 'https://example.com/fallback',
        }],
      })
    }

    const results = await searchWeb({
      query: 'fallback',
      maxResults: 5,
      signal: new AbortController().signal,
    })

    expect(urls[0]).toContain('https://cn.bing.com/search')
    expect(urls[1]).toContain('https://api.duckduckgo.com/')
    expect(results).toEqual([{
      title: 'Fallback result',
      url: 'https://example.com/fallback',
      snippet: 'DuckDuckGo summary',
    }])
  })
})
