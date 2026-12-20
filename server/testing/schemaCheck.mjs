// Test-only: checks a response body against the OpenAPI spec (the subset of JSON Schema the spec uses: type, enum,
// const, required, properties, additionalProperties, items, maxItems, maxLength, oneOf, $ref). Returns a list of
// problems, empty when the body matches.
export function validate(spec, path, method, status, body) {
  const operation = spec.paths[path]?.[method]
  if (!operation) return [`no operation ${method} ${path} in the spec`]
  let response = operation.responses[String(status)]
  if (response?.$ref) response = resolve(spec, response.$ref)
  if (!response) return [`status ${status} isn't documented for ${method} ${path}`]
  return check(spec, response.content['application/json'].schema, body, '$')
}

const resolve = (spec, pointer) => pointer.replace(/^#\//, '').split('/').reduce((node, key) => node[key], spec)
const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value)

function check(spec, schema, value, at) {
  if (!schema || Object.keys(schema).length === 0 || (Object.keys(schema).length === 1 && schema.description)) return []
  if (schema.$ref) return check(spec, resolve(spec, schema.$ref), value, at)
  if (schema.oneOf) {
    const results = schema.oneOf.map((option) => check(spec, option, value, at))
    const passing = results.filter((problems) => problems.length === 0).length
    return passing === 1 ? [] : passing === 0 ? [`${at}: matches none of the options (${results.map((r) => r[0]).join(' | ')})`] : [`${at}: matches more than one option`]
  }
  const problems = []
  if ('const' in schema && value !== schema.const) problems.push(`${at}: must be ${JSON.stringify(schema.const)}`)
  if (schema.type) {
    const types = [].concat(schema.type)
    const actual = typeOf(value)
    if (!types.includes(actual) && !(actual === 'integer' && types.includes('number'))) return [`${at}: expected ${types.join('|')}, got ${actual}`]
  }
  if (schema.enum && !schema.enum.includes(value)) problems.push(`${at}: ${JSON.stringify(value)} isn't one of ${schema.enum.join(', ')}`)
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) problems.push(`${at}: longer than ${schema.maxLength}`)
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) problems.push(`${at}: more than ${schema.maxItems} items`)
    if (schema.items) value.forEach((item, index) => problems.push(...check(spec, schema.items, item, `${at}[${index}]`)))
  }
  if (typeOf(value) === 'object') {
    for (const key of schema.required || []) if (!(key in value)) problems.push(`${at}: missing ${key}`)
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties?.[key]) problems.push(...check(spec, schema.properties[key], item, `${at}.${key}`))
      else if (schema.additionalProperties === false) problems.push(`${at}: unexpected property ${key}`)
      else if (typeof schema.additionalProperties === 'object') problems.push(...check(spec, schema.additionalProperties, item, `${at}.${key}`))
    }
  }
  return problems
}
