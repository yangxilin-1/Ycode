export type WebSearchResult = {
  title: string
  snippet: string
  url: string
}

export async function searchWeb(args: {
  query: string
  maxResults: number
  signal: AbortSignal
}): Promise<WebSearchResult[]> {
  const providers = [
    () => searchBing(args),
    () => searchDuckDuckGo(args),
  ]

  let lastError: unknown
  for (const provider of providers) {
    try {
      const results = await provider()
      if (results.length > 0) return results
    } catch (error) {
      lastError = error
    }
  }

  if (lastError) throw lastError
  return []
}

export function formatWebSearchResults(results: WebSearchResult[]): string {
  return results
    .map((result, index) => [
      `${index + 1}. ${result.title}`,
      result.url ? `   URL: ${result.url}` : '',
      result.snippet ? `   ${result.snippet}` : '',
    ].filter(Boolean).join('\n'))
    .join('\n\n')
}

async function searchBing(args: {
  query: string
  maxResults: number
  signal: AbortSignal
}): Promise<WebSearchResult[]> {
  const url = new URL('https://cn.bing.com/search')
  url.searchParams.set('q', args.query)
  url.searchParams.set('format', 'rss')
  url.searchParams.set('setlang', 'zh-CN')
  url.searchParams.set('cc', 'CN')

  const xml = await fetchText(url.toString(), args.signal, 'application/rss+xml,text/xml,*/*;q=0.8')
  return extractBingRssResults(xml).slice(0, args.maxResults)
}

async function searchDuckDuckGo(args: {
  query: string
  maxResults: number
  signal: AbortSignal
}): Promise<WebSearchResult[]> {
  const url = new URL('https://api.duckduckgo.com/')
  url.searchParams.set('q', args.query)
  url.searchParams.set('format', 'json')
  url.searchParams.set('no_html', '1')
  url.searchParams.set('skip_disambig', '1')

  const data = await fetchJson<Record<string, unknown>>(url.toString(), args.signal)
  return extractDuckDuckGoResults(data).slice(0, args.maxResults)
}

function fetchJson<T>(url: string, signal: AbortSignal): Promise<T> {
  return fetch(url, {
    signal,
    headers: {
      'User-Agent': 'Ycode Desktop/1.0',
      Accept: 'application/json',
    },
  }).then(async (response) => {
    if (!response.ok) {
      throw new Error(`Request failed with HTTP ${response.status}.`)
    }
    return (await response.json()) as T
  })
}

async function fetchText(url: string, signal: AbortSignal, accept: string): Promise<string> {
  const response = await fetch(url, {
    signal,
    headers: {
      'User-Agent': 'Ycode Desktop/1.0',
      Accept: accept,
    },
  })
  if (!response.ok) {
    throw new Error(`Request failed with HTTP ${response.status}.`)
  }
  return response.text()
}

function extractBingRssResults(xml: string): WebSearchResult[] {
  const results: WebSearchResult[] = []
  const itemRegex = /<item\b[\s\S]*?<\/item>/gi
  const items = xml.match(itemRegex) ?? []
  for (const item of items) {
    const title = decodeXml(stripCdata(extractXmlTag(item, 'title'))).trim()
    const url = decodeXml(stripCdata(extractXmlTag(item, 'link'))).trim()
    const snippet = decodeXml(stripCdata(extractXmlTag(item, 'description')))
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!title && !url) continue
    results.push({
      title: title || url || 'Bing result',
      snippet,
      url,
    })
  }
  return dedupeResults(results)
}

function extractXmlTag(xml: string, tagName: string): string {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = xml.match(new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'i'))
  return match?.[1] ?? ''
}

function stripCdata(value: string): string {
  const match = value.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/)
  return match?.[1] ?? value
}

function decodeXml(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
}

function extractDuckDuckGoResults(data: Record<string, unknown>): WebSearchResult[] {
  const results: WebSearchResult[] = []
  const heading = stringFromUnknown(data.Heading)
  const abstractText = stringFromUnknown(data.AbstractText)
  const abstractUrl = stringFromUnknown(data.AbstractURL)
  if (heading || abstractText || abstractUrl) {
    results.push({
      title: heading || abstractUrl || 'DuckDuckGo result',
      snippet: abstractText,
      url: abstractUrl,
    })
  }

  const related = Array.isArray(data.RelatedTopics) ? data.RelatedTopics : []
  for (const item of related) {
    collectRelatedTopic(item, results)
  }

  return dedupeResults(results)
}

function collectRelatedTopic(item: unknown, results: WebSearchResult[]): void {
  if (!item || typeof item !== 'object') return
  const obj = item as Record<string, unknown>
  if (Array.isArray(obj.Topics)) {
    for (const nested of obj.Topics) collectRelatedTopic(nested, results)
    return
  }

  const text = stringFromUnknown(obj.Text)
  const firstUrl = stringFromUnknown(obj.FirstURL)
  if (!text && !firstUrl) return

  const [title, ...rest] = text.split(' - ')
  results.push({
    title: title || firstUrl || 'Search result',
    snippet: rest.join(' - '),
    url: firstUrl,
  })
}

function dedupeResults(results: WebSearchResult[]): WebSearchResult[] {
  return results.filter((result, index, all) =>
    result.title &&
    all.findIndex((entry) => entry.title === result.title && entry.url === result.url) === index,
  )
}

function stringFromUnknown(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}
