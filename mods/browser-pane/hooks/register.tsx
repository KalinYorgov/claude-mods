import type { EngineInterface as Engine, Register } from 'claude-code'

const PANE = 'browser'
const VIEWS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } } as const
type View = keyof typeof VIEWS

// Chromium-family browsers that can screenshot headless, in order of preference.
const MAC_APPS = ['Google Chrome', 'Chromium', 'Brave Browser', 'Microsoft Edge']
const LINUX_BINS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'brave-browser', 'microsoft-edge']

const S = {
  url: '',
  view: 'desktop' as View,
  page: 0, // screens scrolled down
  shot: '', // absolute path of the current PNG
  generation: 0,
  error: '',
  isLoading: false,
  browser: undefined as string | undefined, // resolved once
  isMac: false,
  canCrop: false, // macOS `sips` crops the tall screenshot into one screen
  dir: '', // a private mktemp -d folder for the screenshots, made once
}

// Only web pages and local files: no other scheme reaches the browser or the OS opener.
function normalise(raw: string) {
  const s = raw.trim()
  if (s === '') return ''
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s) && !/^(https?|file):\/\//i.test(s)) return ''
  if (/^(https?|file):\/\//i.test(s)) return s
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?/i.test(s)) return `http://${s}`
  if (s.startsWith('/')) return `file://${s}`
  return `https://${s}`
}

async function findBrowser($: Engine) {
  if (S.browser !== undefined) return S.browser
  const { sysname } = await $.session.machine()
  S.isMac = sysname === 'Darwin'
  const candidates = S.isMac
    ? MAC_APPS.flatMap(app => [`/Applications/${app}.app/Contents/MacOS/${app}`])
    : []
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

// Headless Chrome screenshots a window tall enough to reach the wanted
// screen, then sips crops that screen out, which is what "scroll" means here.
async function capture($: Engine) {
  if (S.url === '') return
  S.isLoading = true
  S.error = ''
  $.ui.invalidate('ui.render')
  const { width, height } = VIEWS[S.view]
  const page = S.canCrop ? S.page : 0
  // sips crops around the centre, so render 2p+1 screens and keep the middle one: screen p
  const tall = height * (2 * page + 1)
  S.generation += 1
    try {
    const browser = await findBrowser($)
    if (browser === undefined) {
      throw new Error('No Chrome, Chromium, Brave or Edge found to render with.')
    }
    if (S.dir === '') {
      const made = await $.process.run(['mktemp', '-d', '-t', 'claude-browser-pane.XXXXXX'])
      if (made.exitCode !== 0 || made.stdout.trim() === '') throw new Error('Could not make a temporary folder.')
      S.dir = made.stdout.trim()
    }
    const full = `${S.dir}/full-${S.generation}.png`
    const out = `${S.dir}/${S.view}-${S.generation}.png`
    const ran = await $.process.run(
      [browser, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
        `--window-size=${width},${tall}`, '--virtual-time-budget=4000', `--screenshot=${full}`, S.url],
      { timeoutMs: 45000 },
    )
    if (ran.exitCode !== 0) throw new Error(ran.stderr.split('\n').find((l: string) => l.trim() !== '') ?? `exit ${ran.exitCode}`)
    if (page === 0) {
      await $.process.run(['cp', full, out])
    } else {
      const crop = await $.process.run(['sips', '-c', String(height), String(width), full, '--out', out])
      if (crop.exitCode !== 0) await $.process.run(['cp', full, out])
    }
    S.shot = out
    // keep only recent captures
    await $.process.run(['find', S.dir, '-name', '*.png', '-mmin', '+30', '-delete'])
  } catch (err) {
    S.error = err instanceof Error ? err.message : String(err)
  } finally {
    S.isLoading = false
    $.ui.invalidate('ui.render')
  }
}

async function go($: Engine, target: string, nextView?: View) {
  const url = normalise(target)
  if (url === '') {
    S.error = `Only http, https and file URLs open here: ${target.slice(0, 80)}`
    return
  }
  S.error = ''
  S.url = url
  S.page = 0
  if (nextView) S.view = nextView
  await $.ui.open({ id: PANE, title: 'Browser' })
  await capture($)
}

async function openOutside($: Engine) {
  if (!/^https?:\/\//i.test(S.url)) return
  await $.process.run(S.isMac ? ['open', S.url] : ['xdg-open', S.url])
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'browse',
      description: 'Show a page in the browser pane: /browse <url> [mobile]',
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
    const [target, mode] = e.args.trim().split(/\s+/)
    if (!target) {
      if (S.url === '') return { text: 'Usage: /browse <url> [mobile]' }
      await $.ui.open({ id: PANE, title: 'Browser', focus: true })
      return { text: `Browser pane: ${S.url}` }
    }
    await go($, target, mode === 'mobile' ? 'mobile' : 'desktop')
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
    const { Box, Text, Button, Image } = $.ui.resolve(e)
    const columns = Math.max(20, Math.min(255, e.props.bodyColumns))
    const { width, height } = VIEWS[S.view]
    // terminal cells are about twice as tall as wide
    const fit = Math.round((columns * height) / width / 2)
    const rows = Math.max(5, Math.min(255, Math.min(fit, (e.viewport?.rows ?? 30) - 5)))

    return (
      <Box flexDirection="column">
        <Box>
          <Text dimColor>{S.url === '' ? 'No page. /browse <url>' : S.url.slice(0, columns - 4)} </Text>
        </Box>
        <Box>
          <Button key="reload" label="Reload" onPress={() => void capture($)} />
          {S.canCrop && (
            <Button key="up" label="Up" onPress={() => { if (S.page > 0) { S.page -= 1; void capture($) } }} />
          )}
          {S.canCrop && (
            <Button key="down" label="Down" onPress={() => { S.page += 1; void capture($) }} />
          )}
          <Button
            key="view"
            label={S.view === 'desktop' ? 'Mobile' : 'Desktop'}
            onPress={() => { S.view = S.view === 'desktop' ? 'mobile' : 'desktop'; S.page = 0; void capture($) }}
          />
          <Button key="open" label="Open outside" onPress={() => void openOutside($)} />
        </Box>
        {S.isLoading && <Text dimColor>Rendering…</Text>}
        {S.error !== '' && <Text color="red">{S.error}</Text>}
        {S.shot !== '' && (
          <Image key="view" source={{ file: S.shot, format: 'png', generation: S.generation }} columns={columns} rows={rows} alt={`screenshot of ${S.url}`} />
        )}
        {S.page > 0 && <Text dimColor>screen {S.page + 1}</Text>}
      </Box>
    )
  })
}
