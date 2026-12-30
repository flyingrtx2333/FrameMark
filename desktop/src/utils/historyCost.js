import { isLocalDerivative, videoCost } from '../../shared/contracts/video-cost.mjs'

const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const units = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })

function formatCost(currency, micros) {
  const value = micros / 1e6
  if (currency === 'CNY') return `¥${money.format(value)}`
  if (currency === 'USD') return `$${money.format(value)}`
  return `${units.format(value)} ${currency === 'points' ? '优云积分' : '积分'}`
}

export function costTotals(totals = {}) {
  return ['CNY', 'USD', 'points', 'credits']
    .filter(currency => totals[currency] != null)
    .map(currency => formatCost(currency, totals[currency]))
}

export function recordBilling(record) {
  const provider = ({ compshare: '优云智算', autodl: 'AutoDL', vgenv: 'vgenv' })[record.generation_provider || record.cloud_h3_provider]
  const cost = videoCost(record)
  if (cost) return { amount: formatCost(cost.currency, cost.amount_micros), detail: cost.currency === 'points' ? '' : provider }
  if (isLocalDerivative(record)) return { label: record.upscale ? '本地超分' : '本地剪辑', detail: '无新增费用' }
  const modes = [record.credential_mode, record.billing_mode, record.billing_status]
  if (modes.includes('NO_CHARGE_EDIT')) return { label: '免费剪辑' }
  if (modes.includes('LOCAL_H3') || modes.includes('LOCAL_GPU') || record.local_h3_config) return { label: '本地机器' }
  if (modes.includes('PLATFORM_H3')) return { label: '平台提供' }
  if (modes.includes('IMPORT') || modes.includes('LOCAL')) return { label: '本机素材', detail: provider }
  if (modes.includes('LOCAL_COMPSHARE')) return { label: '优云智算', detail: '自有 API' }
  if (provider || modes.includes('BYOK') || modes.includes('PROVIDER')) {
    const detail = modes.includes('BYOK') ? '自有 API' : '服务商计费'
    return provider ? { label: provider, detail } : { label: detail }
  }
  if (record.billing_status === 'RELEASED') return { label: '已退回' }
  return { label: record.billing_mode && record.status !== 'SUCCEEDED' ? '待结算' : '—' }
}
