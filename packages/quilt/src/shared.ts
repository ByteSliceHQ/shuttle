export const modes = ['browse', 'inspect', 'comment', 'draw'] as const
export type Mode = (typeof modes)[number]
export type Command = Mode | 'undo' | 'clear' | 'report' | 'capture'
export const connect = 'quilt:connect:1'
export const markLimit = 20

export function redact(value: string): string {
  return value
    .replace(/\b(?:data|blob):[^\s]+/gi, '[inline resource]')
    .replace(/\bp\d+-[\w-]+\.[\w.-]+(:\d+)?/gi, 'preview')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1')
    .replace(/\?[^\s)]*|(?<=\S)#[^\s)]*/g, '')
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[redacted]')
    .replace(
      /\b(password|secret|authorization|cookie|[\w-]*token|api[-_]?key)["']?\s*[:=]\s*.*/gi,
      '$1=[redacted]',
    )
    .replace(/\b(?:sk-|ghp_|github_pat_|eyJ)[\w.-]{12,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400)
}
