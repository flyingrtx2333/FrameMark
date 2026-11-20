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
