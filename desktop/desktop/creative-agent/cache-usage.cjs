// @ts-check
// Context occupancy is the last request. Cache accounting spans every
// planner request (including lookup and repair), only where reported.
/** @param {Array<{prompt_tokens?: number, prompt_tokens_details?: {cached_tokens?: number}, prompt_cache_hit_tokens?: number, input_tokens?: number, input_tokens_details?: {cached_tokens?: number}} | null>} usage */
function cacheUsage(usage) {
  let requests = 0, inputTokens = 0, cachedTokens = 0
  for (const row of usage) {
    const input = row?.prompt_tokens ?? row?.input_tokens
    const hits = row?.prompt_tokens_details?.cached_tokens ?? row?.prompt_cache_hit_tokens
      ?? row?.input_tokens_details?.cached_tokens
    if (!Number.isSafeInteger(input) || input <= 0 || !Number.isSafeInteger(hits) || hits < 0 || hits > input) continue
    requests++
    inputTokens += input
    cachedTokens += hits
  }
  return requests ? { requests, totalRequests: usage.length, inputTokens, cachedTokens } : undefined
}

// A provider may report input without breaking down the cache hits. Never
// mix estimates with measured requests or infer a zero hit rate.
/** @param {Parameters<typeof cacheUsage>[0]} usage */
function plannerUsage(usage) {
  let requests = 0, inputTokens = 0
  for (const row of usage) {
    const input = row?.prompt_tokens ?? row?.input_tokens
    if (!Number.isSafeInteger(input) || input <= 0) continue
    requests++
    inputTokens += input
  }
  return requests ? { requests, totalRequests: usage.length, inputTokens } : undefined
}

module.exports = { cacheUsage, plannerUsage }
