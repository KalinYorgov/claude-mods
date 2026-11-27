import type { EngineInterface as Engine, Register } from 'claude-code'

const PANE = 'browser'
const VIEWS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } } as const
type View = keyof typeof VIEWS
// A real browser's user agent: some sites refuse or strip "HeadlessChrome".
const AGENTS: Record<View, string> = {
  desktop:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  mobile:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
}
// Page time Chrome gets before the screenshot: lazy images and late scripts.
const WAIT_MS = 10000
// Screens in the tall render that Down cuts from. The first screen is always
// rendered at true size: a tall window stretches 100vh layouts.
const SCREENS = 6
const MAX_LINKS = 80
const SEARCH = 'https://html.duckduckgo.com/html/?q='

// Chromium-family browsers that can screenshot headless, in order of preference.
const MAC_APPS = ['Google Chrome', 'Chromium', 'Brave Browser', 'Microsoft Edge']
const LINUX_BINS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'brave-browser', 'microsoft-edge']

type Link = { text: string; href: string }

const S = {
  url: '',
  view: 'desktop' as View,
  history: [] as string[],
  at: -1, // position in history
  links: [] as Link[],
  title: '',
  page: 0, // screens scrolled down
  first: '', // screen 1 at true size
  full: '', // the tall render for scrolling, made on the first Down
  loadId: 0, // the newest load; an older one that finishes late is dropped
  shot: '', // the screen on show
  generation: 0,
  error: '',
  isLoading: false,
  browser: undefined as string | undefined, // resolved once
  isMac: false,
  canCrop: false, // macOS `sips` cuts one screen out of the tall render
  dir: '', // a private mktemp -d folder for the screenshots, made once
}

const screens = () => (S.canCrop ? SCREENS : 1)

// Web pages, local files and search words: no other scheme reaches the browser or the OS opener.
function normalise(raw: string) {
  const s = raw.trim()
  if (s === '') return ''
  if (/^(https?|file):\/\//i.test(s)) return s
  if (/\s/.test(s)) return SEARCH + encodeURIComponent(s)
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) return ''
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?/i.test(s)) return `http://${s}`
  if (s.startsWith('/')) return `file://${s}`
  if (!s.includes('.')) return SEARCH + encodeURIComponent(s)
  return `https://${s}`
}

function decode(s: string) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
}

// href resolved against the page, without relying on a URL global.
function resolve(href: string, base: string) {
  if (/^https?:\/\//i.test(href)) return href
  const origin = /^(https?:\/\/[^/?#]+)/i.exec(base)?.[1]
  if (origin === undefined) return ''
  if (href.startsWith('//')) return `${base.split(':')[0]}:${href}`
  if (href.startsWith('/')) return origin + href
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return ''
  const dir = base.replace(/[?#].*$/, '').replace(/\/[^/]*$/, '/')
  return (dir.length > origin.length ? dir : `${origin}/`) + href.replace(/^\.\//, '')
}

// The page's links, after its scripts ran, as Chrome's DOM dump shows them.
function linksOf(html: string, base: string): Link[] {
  const seen = new Set<string>()
  const out: Link[] = []
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi
  for (let m = re.exec(html); m !== null && out.length < MAX_LINKS; m = re.exec(html)) {
    const raw = resolve(decode((m[1] ?? m[2] ?? '').trim()), base)
    // Search results wrap each link in a redirect: show where it really goes.
    const wrapped = /^https:\/\/duckduckgo\.com\/l\/\?uddg=([^&]+)/.exec(raw)?.[1]
    let href = raw
    try {
      const target = wrapped !== undefined && base.startsWith(SEARCH) ? decodeURIComponent(wrapped) : ''
      if (/^https?:\/\//i.test(target)) href = target
    } catch {
      // a malformed redirect stays as it is
    }
    const label = /aria-label\s*=\s*"([^"]+)"/i.exec(m[0])?.[1] ?? ''
    const text = decode((m[3] ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim() || decode(label)
    if (href === '' || text === '' || seen.has(href) || href.replace(/#.*$/, '') === base.replace(/#.*$/, '')) continue
    seen.add(href)
    out.push({ text, href })
  }
  return out
}

async function findBrowser($: Engine) {
  if (S.browser !== undefined) return S.browser
  const { sysname } = await $.session.machine()
  S.isMac = sysname === 'Darwin'
  const candidates = S.isMac ? MAC_APPS.map(app => `/Applications/${app}.app/Contents/MacOS/${app}`) : []
  for (const path of candidates) {
    if (await $.fs.exists(path)) {
      S.browser = path
      break
    }
  }
  if (S.browser === undefined && !S.isMac) {
    for (const bin of LINUX_BINS) {
      const found = await $.process.run(['sh', '-c', `command -v ${bin}`])
      if (found.exitCode === 0 && found.stdout.trim() !== '') {
        S.browser = found.stdout.trim()
        break
      }
    }
  }
  S.canCrop = S.isMac
  return S.browser
}

async function folder($: Engine) {
  if (S.dir !== '') return S.dir
  const made = await $.process.run(['mktemp', '-d', '-t', 'claude-browser-pane.XXXXXX'])
  if (made.exitCode !== 0 || made.stdout.trim() === '') throw new Error('Could not make a temporary folder.')
  S.dir = made.stdout.trim()
  return S.dir
}

function chromeFlags(view: View) {
  return ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', `--user-agent=${AGENTS[view]}`, `--virtual-time-budget=${WAIT_MS}`]
}

function failure(ran: { exitCode: number; stderr: string }) {
  return new Error(ran.stderr.split('\n').find((l: string) => l.trim() !== '') ?? `exit ${ran.exitCode}`)
}

// Screen 1 at true size and, beside it, Chrome's DOM dump for the title and links.
async function load($: Engine) {
  if (S.url === '') return
  const id = ++S.loadId
  S.isLoading = true
  S.error = ''
  $.ui.invalidate('ui.render')
  try {
    const browser = await findBrowser($)
    if (browser === undefined) throw new Error('No Chrome, Chromium, Brave or Edge found to render with.')
    const dir = await folder($)
    const { url, view } = S
    const { width, height } = VIEWS[view]
    S.generation += 1
    const first = `${dir}/first-${S.generation}.png`
    const [shot, dom] = await Promise.all([
      $.process.run([browser, ...chromeFlags(view), `--window-size=${width},${height}`, `--screenshot=${first}`, url], { timeoutMs: 60000 }),
      $.process.run([browser, ...chromeFlags(view), `--window-size=${width},${height}`, '--dump-dom', url], { timeoutMs: 60000 }),
    ])
    if (id !== S.loadId) return
    if (shot.exitCode !== 0) throw failure(shot)
    const html = dom.exitCode === 0 ? dom.stdout : ''
    S.first = first
    S.shot = first
    S.full = ''
    S.page = 0
    S.links = linksOf(html, url)
    S.title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim()
    // keep only recent captures
    await $.process.run(['find', dir, '-name', '*.png', '-mmin', '+30', '-delete'])
  } catch (err) {
    if (id === S.loadId) S.error = err instanceof Error ? err.message : String(err)
  } finally {
    if (id === S.loadId) S.isLoading = false
    $.ui.invalidate('ui.render')
  }
}

// Down cuts screens from one tall render, made on the first Down; a tall
// window stretches 100vh layouts, so these screens are approximate.
async function scroll($: Engine, by: number) {
  const page = S.page + by
  if (page < 0 || page >= screens() || S.first === '' || S.isLoading) return
  if (page === 0) {
    S.page = 0
    S.shot = S.first
    $.ui.invalidate('ui.render')
    return
  }
  const id = S.loadId
  const { url, view } = S
  const { width, height } = VIEWS[view]
  try {
    if (S.full === '') {
      S.isLoading = true
      $.ui.invalidate('ui.render')
      const browser = await findBrowser($)
      if (browser === undefined) return
      const full = `${await folder($)}/full-${++S.generation}.png`
      const ran = await $.process.run(
        [browser, ...chromeFlags(view), `--window-size=${width},${height * SCREENS}`, `--screenshot=${full}`, url],
        { timeoutMs: 60000 },
      )
      if (id !== S.loadId) return
      if (ran.exitCode !== 0) throw failure(ran)
      S.full = full
    }
    const out = `${S.dir}/screen-${++S.generation}.png`
    // sips measures a positive --cropOffset from the top; 0 would mean centred, never used here.
    const cut = await $.process.run(['sips', '-c', String(height), String(width), '--cropOffset', String(page * height), '0', S.full, '--out', out])
    if (id !== S.loadId) return
    if (cut.exitCode !== 0) throw failure(cut)
    S.page = page
    S.shot = out
  } catch (err) {
    S.error = err instanceof Error ? err.message : String(err)
  } finally {
    if (id === S.loadId) S.isLoading = false
    $.ui.invalidate('ui.render')
  }
}

async function go($: Engine, target: string, nextView?: View) {
  const url = normalise(target)
  if (url === '') {
    S.error = `Only http, https and file URLs open here: ${target.slice(0, 80)}`
    $.ui.invalidate('ui.render')
    return
  }
  S.error = ''
  S.url = url
  S.history = [...S.history.slice(0, S.at + 1), url]
  S.at = S.history.length - 1
  if (nextView) S.view = nextView
  await $.ui.open({ id: PANE, title: 'Browser', rows: 40, columns: 110 })
  await load($)
}

async function step($: Engine, by: number) {
  const at = S.at + by
  if (at < 0 || at >= S.history.length) return
  S.at = at
  S.url = S.history[at] ?? ''
  await load($)
}

async function setView($: Engine, view: View) {
  S.view = view
  await load($)
}

async function openOutside($: Engine) {
  if (!/^https?:\/\//i.test(S.url)) return
  await $.process.run(S.isMac ? ['open', S.url] : ['xdg-open', S.url])
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'browse',
      description: 'Browser pane: /browse <url | search words | link number | back | forward> [mobile]',
    })
    await $.tool.register({
      name: 'browser_preview',
      description:
        'Show a web page (http/https URL, localhost dev server or local HTML file path) in the ' +
        "person's browser pane beside the chat, so they can review it without leaving the terminal. " +
        'Use after building or changing a page. It does not return the page content.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL or absolute file path to show' },
          mobile: { type: 'boolean', description: 'Render at a phone width (390px)' },
        },
        required: ['url'],
      },
    })
    return next(e)
  })

  on('command.run', { command: 'browse' }, async ($, e) => {
    const words = e.args.trim().split(/\s+/).filter(Boolean)
    const isMobile = words[words.length - 1] === 'mobile'
    const target = (isMobile ? words.slice(0, -1) : words).join(' ')
    if (target === '') {
      if (S.url === '') return { text: 'Usage: /browse <url | search words | link number | back | forward> [mobile]' }
      await $.ui.open({ id: PANE, title: 'Browser', focus: true })
      return { text: `Browser pane: ${S.url}` }
    }
    if (target === 'back' || target === 'forward') {
      await step($, target === 'back' ? -1 : 1)
    } else if (/^\d+$/.test(target)) {
      const link = S.links[Number(target) - 1]
      if (link === undefined) return { text: `No link ${target} on this page.` }
      await go($, link.href, isMobile ? 'mobile' : undefined)
    } else {
      await go($, target, isMobile ? 'mobile' : 'desktop')
    }
    return { text: S.error ? `Could not render ${S.url}: ${S.error}` : `Showing ${S.url} in the browser pane.` }
  })

  // The model's tool, served once the call is allowed.
  on('tool.run', { tool: 'mcp__browser-pane__browser_preview' }, async ($, e) => {
    const url = typeof e.url === 'string' ? e.url : ''
    if (url === '') return { deny: 'No url given.' }
    await go($, url, e.mobile === true ? 'mobile' : 'desktop')
    return S.error
      ? { deny: `Could not render ${S.url}: ${S.error}` }
      : { result: `Showing ${S.url} in the browser pane (${S.view}).` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if (e.surface !== 'terminal') {
      const { Text } = $.ui.resolve(e)
      return <Text dimColor>The browser pane draws in the terminal only. {S.url}</Text>
    }
    const { Box, Text, Button, Image, Input } = $.ui.resolve(e)
    const columns = Math.max(20, Math.min(255, e.props.bodyColumns))
    const { width, height } = VIEWS[S.view]
    // terminal cells are about twice as tall as wide
    const fit = Math.round((columns * height) / width / 2)
    const rows = Math.max(5, Math.min(255, Math.min(fit, (e.viewport?.rows ?? 30) - 8)))

    return (
      <Box flexDirection="column">
        <Input
          key={`address-${S.at}-${S.url}`}
          label="Address"
          placeholder="URL or search words, Enter to go"
          value={S.url}
          submitLabel="Go"
          onSubmit={value => void go($, value)}
        />
        <Box>
          <Button key="back" label="◀ Back" onPress={() => void step($, -1)} />
          <Button key="forward" label="Forward ▶" onPress={() => void step($, 1)} />
          <Button key="reload" label="Reload" onPress={() => void load($)} />
          {S.canCrop && <Button key="up" label="▲ Up" onPress={() => void scroll($, -1)} />}
          {S.canCrop && <Button key="down" label="▼ Down" onPress={() => void scroll($, 1)} />}
          <Button
            key="view"
            label={S.view === 'desktop' ? 'Mobile' : 'Desktop'}
            onPress={() => void setView($, S.view === 'desktop' ? 'mobile' : 'desktop')}
          />
          <Button key="open" label="Open outside" onPress={() => void openOutside($)} />
        </Box>
        {S.title !== '' && <Text bold>{S.title.slice(0, columns - 2)}</Text>}
        {S.isLoading && <Text dimColor>Loading… (up to {WAIT_MS / 1000}s of page time)</Text>}
        {S.error !== '' && <Text color="red">{S.error}</Text>}
        {S.shot !== '' && (
          <Image key="page" source={{ file: S.shot, format: 'png', generation: S.generation }} columns={columns} rows={rows} alt={`screenshot of ${S.url}`} />
        )}
        {S.shot !== '' && S.canCrop && <Text dimColor>screen {S.page + 1} of {screens()}{S.page > 0 ? ' (approximate)' : ''}</Text>}
        {S.links.length > 0 && <Text dimColor>Links ({S.links.length}), or /browse &lt;number&gt;:</Text>}
        {S.links.map((l, i) => (
          <Button key={`link-${i}`} label={`${i + 1}. ${l.text.slice(0, Math.max(10, columns - 8))}`} onPress={() => void go($, l.href)} />
        ))}
      </Box>
    )
  })
}
