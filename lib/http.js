import { MAX_BODY_BYTES } from './constants.js'
import { describe } from './util.js'

/**
 * Read a full request body as JSON.
 *
 * @param req - incoming Node request.
 * @returns the parsed body; an absent body parses as `{}`.
 */
export async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  return JSON.parse(text)
}


/** Answer one JSON response. */
export function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.byteLength),
    'cache-control': 'no-store',
  })
  res.end(body)
}


/**
 * Refuse anything that did not come from this plugin's own page.
 *
 * `/plugins` routes answer without the shell's session authorization, so a bare
 * endpoint here would let any local page or process trigger a deletion. The
 * marker header cannot be set by a cross-origin form or simple request (it
 * forces a preflight the web server does not answer), and the origin check
 * rejects a same-shape request from another page's origin.
 *
 * @param req - incoming request.
 */
export function requireOwnPage(req) {
  if (req.headers?.['x-dsh-plugin-remover'] !== '1') throw new Error('缺少插件请求标记')
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '' || origin === 'null') return
  let originHost = null
  try {
    originHost = new URL(origin).host
  } catch {
    throw new Error('请求来源不合法')
  }
  const host = req.headers.host
  if (typeof host === 'string' && host !== '' && originHost !== host) throw new Error('已拒绝跨站请求')
}
