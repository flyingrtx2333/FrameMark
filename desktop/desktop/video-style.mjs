const styleLabel = /画面风格\s*[：:]/
const structuredPrompt = /(?:^|\n)(?:summary|subject_definitions|integrated_multimodal_description)\s*:/i

export function appendVideoStyle(prompt, style, override = false) {
  const text = String(prompt || '').trim()
  const styleText = [style?.style_name || style?.styleName,
    style?.prompt?.trim() || (style?.style_description || style?.styleDescription)?.trim()].filter(Boolean).join('。')
  if (!text || !styleText) return text
  if (!override && (styleLabel.test(text) || structuredPrompt.test(text))) return text

  const lines = text.split('\n')
  const content = override ? lines.filter(line => line.trimStart().search(styleLabel) !== 0) : lines
  const description = `画面风格：${styleText}`
  if (override && structuredPrompt.test(text)) {
    const visualSection = content.findIndex(line => ['detailed_description:', 'integrated_multimodal_description:']
      .some(field => line.trimStart().toLowerCase().startsWith(field)))
    if (visualSection >= 0) {
      content.splice(visualSection + 1, 0, description)
      return content.join('\n')
    }
  }
  return [...content, description].join('\n')
}
