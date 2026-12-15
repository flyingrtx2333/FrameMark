// @ts-check
/** @typedef {(path:string, options?:RequestInit) => Promise<unknown>} Request */
/** @typedef {{item?:string, query?:Record<string,string>, body?:object}} Options */

/** @param {unknown} value @returns {value is Record<string,unknown>} */
export const object = value => !!value && typeof value === 'object' && !Array.isArray(value)

/** @param {unknown} value @param {string} message */
export function requireInput(value, message) {
  if (!value) throw Object.assign(new Error(message), {status:422})
}

/** @param {string} id */
function identifier(id) {
  requireInput(typeof id === 'string' && id && !id.includes('/') && !id.includes('\\') && id !== '.' && id !== '..', '无效的工作台标识')
  return encodeURIComponent(id)
}

/**
 * @template T
 * @param {'GET'|'PATCH'|'PUT'|'POST'} method
 * @param {string} path
 * @param {(value:unknown) => value is T} valid
 * @param {(input:unknown)=>void} [validate]
 */
export function endpoint(method, path, valid, validate = () => {}) {
  const segments = ['api','story',...path.split('/')]
  return {
    method, path, validate,
    /** @param {string} id @param {string} [item] */
    url(id, item) {
      return '/' + segments.map(key => key === ':id' ? identifier(id) : key === ':item' ? identifier(item) : key).join('/')
    },
    /** @param {string} verb @param {string[]} parts */
    matches(verb, parts) {
      return method === verb && segments.length === parts.length && segments.every((key,i) =>
        key.startsWith(':') ? Boolean(parts[i]) : key === parts[i])
    },
    /** @param {unknown} value @returns {T} */
    read(value) {
      if (!valid(value)) throw new Error('工作台响应格式错误')
      return value
    },
  }
}

/** @param {Request} request */
export function clientFor(request) {
  /**
   * @template T
   * @param {ReturnType<typeof endpoint<T>>} route
   * @param {string} id
   * @param {Options} [options]
   */
  return async function call(route, id, {item, query, body} = {}) {
    route.validate(body)
    const url = route.url(id, item) + (query ? '?' + new URLSearchParams(query) : '')
    return route.read(await request(url, {method:route.method, body:body instanceof FormData ? body : JSON.stringify(body)}))
  }
}
