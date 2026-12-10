export async function copyPlainText(text) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Electron can deny async permissions while allowing a user-initiated copy.
    const onCopy = event => {
      event.clipboardData.setData('text/plain', text)
      event.preventDefault()
    }
    document.addEventListener('copy', onCopy, { once: true })
    try {
      if (!document.execCommand('copy')) throw new Error('Clipboard write failed')
    } finally {
      document.removeEventListener('copy', onCopy)
    }
  }
}

const storyboardColumns = ['景别/运镜', '画面与动作', '台词/旁白', '音效/特效', '字幕']

export function formatStoryboardTable(shots) {
  const headers = ['镜号', '时长', ...storyboardColumns]
  const cell = value => String(value ?? '').trim().replaceAll('|', '\\|').replaceAll('\n', '<br>')
  const tableRow = columns => `| ${columns.map(cell).join(' | ')} |`
  const rows = shots.map(({ number, duration, prompt, framing, dialogue }) => {
    const fields = new Map(storyboardColumns.map(name => [name, []]))
    let column = '画面与动作'
    let structured = false
    for (const line of String(prompt || '').split('\n')) {
      const colon = line.indexOf('：')
      const label = line.slice(0, colon)
      if (colon >= 0 && fields.has(label)) {
        column = label
        structured = true
        fields.get(column).push(line.slice(colon + 1))
      } else fields.get(column).push(line)
    }
    if (!structured) {
      fields.get('景别/运镜').push(framing || '')
      fields.get('台词/旁白').push(dialogue || '')
    }
    return tableRow([number, `${duration} 秒`, ...storyboardColumns.map(name => fields.get(name).join('\n'))])
  })
  return [tableRow(headers), tableRow(headers.map(() => '---')), ...rows].join('\n')
}
