// @ts-check
/** @import { VideoTakeRecord as Video, VideoPrice } from '../types/domain' */

/** @param {unknown} value @returns {VideoPrice | null} */
export function providerPrice(value) {
  const price = /** @type {VideoPrice} */ (value)
  if (!price || !['CNY', 'USD'].includes(price.currency) ||
    !Number.isSafeInteger(price.amount_micros) || price.amount_micros < 0) return null
  return { currency: price.currency, amount_micros: price.amount_micros }
}

/** @param {Video} video */
export function isLocalDerivative(video) {
  return Boolean(video.upscale || (video.edit && video.edit.mode !== 'PERSON_REPLACEMENT'))
}

/** @param {Video} video */
export function needsVideoPrice(video) {
  return video.status === 'SUCCEEDED' && video.cloud_h3_provider === 'vgenv' && video.provider_task_id &&
    !video.copied_from_video_id && !isLocalDerivative(video) && !providerPrice(video.provider_price)
}

/** Keep provider points, platform credits and settlement currencies separate.
 * @param {Video} video */
export function videoCost(video) {
  if (video.status !== 'SUCCEEDED' || video.copied_from_video_id || isLocalDerivative(video) ||
      ['NO_CHARGE_EDIT', 'RELEASED'].includes(video.billing_status)) return null
  const price = providerPrice(video.provider_price)
  if (price) return price
  for (const [currency, amount] of [
    ['CNY', video.balance_consumed_cny], ['credits', video.balance_consumed_credits], ['points', video.consumed_points],
  ]) {
    if (typeof amount !== 'number' && !(typeof amount === 'string' && amount.trim())) continue
    const micros = Math.round(Number(amount) * 1e6)
    if (Number.isSafeInteger(micros) && micros >= 0) return { currency, amount_micros: micros }
  }
  return null
}
